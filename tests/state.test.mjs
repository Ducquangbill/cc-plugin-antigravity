import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  cancelJob,
  getStateDir,
  listJobs,
  loadConfig,
  loadJob,
  saveConfig,
  saveJob,
} from "../scripts/lib/jobs.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMPANION = path.resolve(__dirname, "..", "scripts", "claude-companion.mjs");

function createFakeClaude(dir) {
  const jsPath = path.join(dir, "fake-claude.mjs");
  fs.writeFileSync(
    jsPath,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("2.1.0 (Fake Claude)");
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "status") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "oauth_token" }));
  process.exit(0);
}
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { stdin += c; });
process.stdin.on("end", () => {
  const delay = process.env.FAKE_CLAUDE_DELAY_MS ? Number(process.env.FAKE_CLAUDE_DELAY_MS) : 0;
  setTimeout(() => {
    console.log(JSON.stringify({
      type: "result",
      is_error: false,
      session_id: "fake-session-state",
      total_cost_usd: 0.001,
      duration_ms: 5,
      result: "ok",
    }));
  }, delay);
});
`,
    "utf8",
  );

  if (process.platform === "win32") {
    const cmdPath = path.join(dir, "fake-claude.cmd");
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, "utf8");
    return cmdPath;
  }
  fs.chmodSync(jsPath, 0o755);
  return jsPath;
}

function initRepo(dir) {
  spawnSync("git", ["init", "-q"], { cwd: dir, windowsHide: true });
  spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, windowsHide: true });
  spawnSync("git", ["config", "user.name", "Test"], { cwd: dir, windowsHide: true });
  fs.writeFileSync(path.join(dir, "file.txt"), "hello\n", "utf8");
  spawnSync("git", ["add", "."], { cwd: dir, windowsHide: true });
  spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: dir, windowsHide: true });
}

function runCompanion(args, env, cwd) {
  const merged = { ...process.env, ...env };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete merged[k];
  }
  return spawnSync(process.execPath, [COMPANION, ...args], {
    cwd,
    env: merged,
    encoding: "utf8",
    windowsHide: true,
  });
}

test("getStateDir uses OS user-data dir when CLAUDE_PLUGIN_STATE_DIR is unset and shares Git root with subdirectories", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-state-"));
  const dataRoot = path.join(tmp, "data");
  const repo = path.join(tmp, "repo");
  const nested = path.join(repo, "a", "b");
  const nonGit = path.join(tmp, "non-git");
  const fakeBin = createFakeClaude(tmp);
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(nonGit, { recursive: true });
  initRepo(repo);

  const prevOverride = process.env.CLAUDE_PLUGIN_STATE_DIR;
  const prevLocalAppData = process.env.LOCALAPPDATA;
  const prevXdg = process.env.XDG_DATA_HOME;

  try {
    delete process.env.CLAUDE_PLUGIN_STATE_DIR;
    const expectedBase = path.join(dataRoot, "cc-plugin-antigravity");
    if (process.platform === "win32") {
      process.env.LOCALAPPDATA = dataRoot;
    } else {
      process.env.XDG_DATA_HOME = dataRoot;
    }

    const rootState = getStateDir(repo);
    const nestedState = getStateDir(nested);
    const nonGitState = getStateDir(nonGit);

    assert.equal(path.dirname(rootState), expectedBase);
    assert.equal(rootState, nestedState);
    assert.equal(path.dirname(nonGitState), expectedBase);
    assert.notEqual(nonGitState, rootState);

    const env = {
      CLAUDE_BIN: fakeBin,
      CLAUDE_PLUGIN_STATE_DIR: undefined,
      ...(process.platform === "win32" ? { LOCALAPPDATA: dataRoot } : { XDG_DATA_HOME: dataRoot }),
    };

    const setup = runCompanion(["setup", "--enable-review-gate"], env, repo);
    assert.equal(setup.status, 0, setup.stderr);
    assert.equal(loadConfig(nested).stopReviewGate, true);

    const rescue = runCompanion(["rescue", "--json", "root task"], env, repo);
    assert.equal(rescue.status, 0, rescue.stderr);
    const job = JSON.parse(rescue.stdout);

    const statusSub = runCompanion(["status", "--json"], env, nested);
    assert.equal(statusSub.status, 0, statusSub.stderr);
    const listed = JSON.parse(statusSub.stdout);
    assert.ok(listed.some((j) => j.id === job.id));

    const resultSub = runCompanion(["result", job.id, "--json"], env, nested);
    assert.equal(resultSub.status, 0, resultSub.stderr);
    assert.equal(JSON.parse(resultSub.stdout).id, job.id);
  } finally {
    if (prevOverride === undefined) delete process.env.CLAUDE_PLUGIN_STATE_DIR;
    else process.env.CLAUDE_PLUGIN_STATE_DIR = prevOverride;
    if (prevLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = prevLocalAppData;
    if (prevXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = prevXdg;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("persisted job JSON omits prompt and diff body, and handoff files are deleted on pickup and cancel", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-handoff-"));
  const stateDir = path.join(tmp, "state");
  const repo = path.join(tmp, "repo");
  const fakeBin = createFakeClaude(tmp);
  fs.mkdirSync(repo, { recursive: true });
  initRepo(repo);
  const secretDiff = "SECRET_DIFF_LINE_42";
  fs.writeFileSync(path.join(repo, "file.txt"), `${secretDiff}\n`, "utf8");
  const env = { CLAUDE_BIN: fakeBin, CLAUDE_PLUGIN_STATE_DIR: stateDir };

  try {
    const rev = runCompanion(["review", "--json"], env, repo);
    assert.equal(rev.status, 0, rev.stderr);
    const revJob = JSON.parse(rev.stdout);
    const rawRevFile = fs.readFileSync(path.join(stateDir, `${revJob.id}.json`), "utf8");
    assert.equal("prompt" in revJob, false);
    assert.equal("jsonSchema" in revJob, false);
    assert.equal(rawRevFile.includes("prompt"), false);
    assert.equal(rawRevFile.includes(secretDiff), false);

    const bgFast = runCompanion(["rescue", "--background", "--json", "secret bg task"], env, repo);
    assert.equal(bgFast.status, 0, bgFast.stderr);
    const bgFastInfo = JSON.parse(bgFast.stdout);

    const prevState = process.env.CLAUDE_PLUGIN_STATE_DIR;
    process.env.CLAUDE_PLUGIN_STATE_DIR = stateDir;
    try {
      const deadline = Date.now() + 5000;
      let handoffLeft = true;
      while (Date.now() < deadline) {
        const files = fs.readdirSync(stateDir);
        handoffLeft = files.some((f) => f.endsWith(".handoff.json"));
        const saved = loadJob(repo, bgFastInfo.id);
        if (!handoffLeft && saved && saved.status === "completed") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(handoffLeft, false);

      const rawBgFast = fs.readFileSync(path.join(stateDir, `${bgFastInfo.id}.json`), "utf8");
      assert.equal(rawBgFast.includes('"prompt"'), false);
      assert.equal(rawBgFast.includes("secret bg task"), false);
      assert.equal(JSON.parse(rawBgFast).target, "rescue task");

      const handoffPath = path.join(stateDir, "rsc-manual.handoff.json");
      saveJob(repo, {
        id: "rsc-manual",
        kind: "rescue",
        status: "running",
        cwd: repo,
        target: "manual",
        createdAt: new Date().toISOString(),
      });
      fs.writeFileSync(handoffPath, JSON.stringify({ prompt: "must disappear" }), "utf8");
      fs.writeFileSync(path.join(stateDir, "stray.tmp"), "{}", "utf8");

      const ids = listJobs(repo).map((j) => j.id);
      assert.equal(ids.includes("rsc-manual"), true);
      assert.equal(ids.some((id) => String(id).includes("handoff")), false);
      const cancelled = cancelJob(repo, "rsc-manual");
      assert.equal(cancelled.ok, true);
      assert.equal(fs.existsSync(handoffPath), false);
    } finally {
      if (prevState === undefined) delete process.env.CLAUDE_PLUGIN_STATE_DIR;
      else process.env.CLAUDE_PLUGIN_STATE_DIR = prevState;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("saveJob prunes job files beyond 50 newest while preserving config.json and active running jobs", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-prune-"));
  const stateDir = path.join(tmp, "state");
  const prevState = process.env.CLAUDE_PLUGIN_STATE_DIR;
  process.env.CLAUDE_PLUGIN_STATE_DIR = stateDir;

  try {
    saveConfig(tmp, { stopReviewGate: true });
    saveJob(tmp, {
      id: "rsc-active",
      kind: "rescue",
      status: "running",
      pid: process.pid,
      cwd: tmp,
      target: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    for (let i = 1; i <= 54; i += 1) {
      const ts = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
      const id = `rsc-${String(i).padStart(3, "0")}`;
      fs.writeFileSync(path.join(stateDir, `${id}.pid`), "12345", "utf8");
      saveJob(tmp, {
        id,
        kind: "rescue",
        status: "completed",
        cwd: tmp,
        target: `job ${i}`,
        createdAt: ts,
      });
    }

    const jobFiles = fs
      .readdirSync(stateDir)
      .filter((f) => f.endsWith(".json") && f !== "config.json" && !f.endsWith(".handoff.json"));
    assert.equal(jobFiles.length, 50);
    assert.equal(fs.existsSync(path.join(stateDir, "config.json")), true);
    assert.equal(loadConfig(tmp).stopReviewGate, true);
    assert.equal(jobFiles.includes("rsc-active.json"), true);
    assert.equal(jobFiles.includes("rsc-001.json"), false);
    assert.equal(jobFiles.includes("rsc-005.json"), false);
    assert.equal(fs.existsSync(path.join(stateDir, "rsc-001.pid")), false);
    assert.equal(fs.existsSync(path.join(stateDir, "rsc-005.pid")), false);
    assert.equal(jobFiles.includes("rsc-006.json"), true);
    assert.equal(jobFiles.includes("rsc-054.json"), true);
  } finally {
    if (prevState === undefined) delete process.env.CLAUDE_PLUGIN_STATE_DIR;
    else process.env.CLAUDE_PLUGIN_STATE_DIR = prevState;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("getStateDir uses XDG_DATA_HOME and preserves case on Unix platforms", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-unix-"));
  const xdgRoot = path.join(tmp, "xdg");
  const lowerDir = path.join(tmp, "case-dir");
  const upperDir = path.join(tmp, "CASE-DIR");
  const prevPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  const prevOverride = process.env.CLAUDE_PLUGIN_STATE_DIR;
  const prevXdg = process.env.XDG_DATA_HOME;

  try {
    delete process.env.CLAUDE_PLUGIN_STATE_DIR;
    process.env.XDG_DATA_HOME = xdgRoot;
    Object.defineProperty(process, "platform", { value: "linux", configurable: true });

    const lowerState = getStateDir(lowerDir);
    const upperState = getStateDir(upperDir);
    assert.equal(path.dirname(lowerState), path.join(xdgRoot, "cc-plugin-antigravity"));
    assert.equal(path.dirname(upperState), path.join(xdgRoot, "cc-plugin-antigravity"));
    assert.notEqual(lowerState, upperState);
  } finally {
    if (prevPlatform) Object.defineProperty(process, "platform", prevPlatform);
    if (prevOverride === undefined) delete process.env.CLAUDE_PLUGIN_STATE_DIR;
    else process.env.CLAUDE_PLUGIN_STATE_DIR = prevOverride;
    if (prevXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = prevXdg;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("fast-finishing background worker terminal status is never overwritten back to running", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-race-"));
  const stateDir = path.join(tmp, "state");
  const runnerPath = path.join(tmp, "race-runner.mjs");
  const companionUrl = new URL("../scripts/claude-companion.mjs", import.meta.url).href;

  fs.writeFileSync(
    runnerPath,
    `import childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

const stateDir = process.env.CLAUDE_PLUGIN_STATE_DIR;
childProcess.spawn = (_cmd, args) => {
  const jobId = args[2];
  const file = path.join(stateDir, jobId + ".json");
  const job = JSON.parse(fs.readFileSync(file, "utf8"));
  job.status = "completed";
  job.pid = 424242;
  job.result = "fast done";
  job.finishedAt = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify(job, null, 2), "utf8");
  fs.rmSync(path.join(stateDir, jobId + ".handoff.json"), { force: true });
  return { pid: 424242, unref() {} };
};
syncBuiltinESMExports();

process.argv = [process.execPath, ${JSON.stringify(COMPANION)}, "rescue", "--background", "--json", "fast race task"];
await import(${JSON.stringify(companionUrl)});
`,
    "utf8",
  );

  try {
    const res = spawnSync(process.execPath, [runnerPath], {
      cwd: tmp,
      env: { ...process.env, CLAUDE_PLUGIN_STATE_DIR: stateDir },
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(res.status, 0, res.stderr);
    const output = JSON.parse(res.stdout);
    assert.equal(output.status, "completed");

    const saved = JSON.parse(fs.readFileSync(path.join(stateDir, `${output.id}.json`), "utf8"));
    assert.equal(saved.status, "completed");
    assert.equal(saved.result, "fast done");
    assert.equal(fs.existsSync(path.join(stateDir, `${output.id}.handoff.json`)), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("parent never writes job JSON after spawnBackgroundWorker and cancelJob/listJobs use pid file for queued jobs", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-pid-"));
  const stateDir = path.join(tmp, "state");
  const runnerPath = path.join(tmp, "queued-runner.mjs");
  const companionUrl = new URL("../scripts/claude-companion.mjs", import.meta.url).href;

  fs.writeFileSync(
    runnerPath,
    `import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

childProcess.spawn = () => ({ pid: 99999999, unref() {} });
syncBuiltinESMExports();

process.argv = [process.execPath, ${JSON.stringify(COMPANION)}, "rescue", "--background", "--json", "queued task"];
await import(${JSON.stringify(companionUrl)});
`,
    "utf8",
  );

  const prevState = process.env.CLAUDE_PLUGIN_STATE_DIR;
  process.env.CLAUDE_PLUGIN_STATE_DIR = stateDir;

  try {
    const res = spawnSync(process.execPath, [runnerPath], {
      cwd: tmp,
      env: { ...process.env, CLAUDE_PLUGIN_STATE_DIR: stateDir },
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(res.status, 0, res.stderr);
    const output = JSON.parse(res.stdout);
    assert.equal(output.status, "running");
    assert.equal(output.pid, 99999999);

    const jobPath = path.join(stateDir, `${output.id}.json`);
    const pidPath = path.join(stateDir, `${output.id}.pid`);
    const handoffPath = path.join(stateDir, `${output.id}.handoff.json`);

    const savedQueued = JSON.parse(fs.readFileSync(jobPath, "utf8"));
    assert.equal(savedQueued.status, "queued");
    assert.equal(savedQueued.pid, undefined);
    assert.equal(fs.readFileSync(pidPath, "utf8").trim(), "99999999");

    const cancelled = cancelJob(tmp, output.id);
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.job.status, "cancelled");
    assert.equal(fs.existsSync(pidPath), false);
    assert.equal(fs.existsSync(handoffPath), false);

    saveJob(tmp, {
      id: "rsc-dead-queued",
      kind: "rescue",
      status: "queued",
      cwd: tmp,
      target: "dead queued",
      createdAt: new Date().toISOString(),
    });
    const deadPidPath = path.join(stateDir, "rsc-dead-queued.pid");
    const deadHandoffPath = path.join(stateDir, "rsc-dead-queued.handoff.json");
    fs.writeFileSync(deadPidPath, "99999998", "utf8");
    fs.writeFileSync(deadHandoffPath, JSON.stringify({ prompt: "secret dead prompt" }), "utf8");

    const listed = listJobs(tmp);
    const deadJob = listed.find((j) => j.id === "rsc-dead-queued");
    assert.equal(deadJob.status, "failed");
    assert.equal(fs.existsSync(deadPidPath), false);
    assert.equal(fs.existsSync(deadHandoffPath), false);
  } finally {
    if (prevState === undefined) delete process.env.CLAUDE_PLUGIN_STATE_DIR;
    else process.env.CLAUDE_PLUGIN_STATE_DIR = prevState;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
