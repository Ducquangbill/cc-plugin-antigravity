import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMPANION = path.resolve(__dirname, "..", "scripts", "claude-companion.mjs");

const FAKE_SESSION_ID = "11111111-2222-3333-4444-555555555555";

function createFakeClaude(dir) {
  const jsPath = path.join(dir, "fake-claude.mjs");
  fs.writeFileSync(
    jsPath,
    `#!/usr/bin/env node
import fs from "node:fs";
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
  if (process.env.FAKE_CLAUDE_STARTED_FILE) {
    fs.writeFileSync(process.env.FAKE_CLAUDE_STARTED_FILE, String(process.pid), "utf8");
  }
  const delay = process.env.FAKE_CLAUDE_DELAY_MS ? Number(process.env.FAKE_CLAUDE_DELAY_MS) : 0;
  setTimeout(() => {
    if (process.env.FAKE_CLAUDE_STDOUT) {
      process.stdout.write(process.env.FAKE_CLAUDE_STDOUT);
      process.exit(Number(process.env.FAKE_CLAUDE_EXIT || 1));
    }
    const resumeIdx = args.indexOf("--resume");
    const resumed = resumeIdx >= 0 ? args[resumeIdx + 1] : null;
    console.log(JSON.stringify({
      type: "result",
      is_error: false,
      session_id: resumed || "${FAKE_SESSION_ID}",
      total_cost_usd: 0.005,
      duration_ms: 42,
      result: "Handled: " + stdin.trim() + (resumed ? " [resumed:" + resumed + "]" : ""),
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

function runCompanion(args, env, cwd) {
  return spawnSync(process.execPath, [COMPANION, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    windowsHide: true,
  });
}

test("companion setup, rescue, resume, status, result, and background cancel lifecycle", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-e2e-"));
  const stateDir = path.join(tmp, "state");
  const fakeBin = createFakeClaude(tmp);
  const env = { CLAUDE_BIN: fakeBin, CLAUDE_PLUGIN_STATE_DIR: stateDir };

  try {
    // setup
    const setup = runCompanion(["setup"], env, tmp);
    assert.equal(setup.status, 0, setup.stderr);
    assert.match(setup.stdout, /OK \(2\.1\.0/);

    // foreground rescue
    const rescue = runCompanion(["rescue", "fix bug 1"], env, tmp);
    assert.equal(rescue.status, 0, rescue.stderr);
    assert.match(rescue.stdout, /Handled: fix bug 1/);
    assert.match(rescue.stdout, new RegExp(`claude --resume ${FAKE_SESSION_ID}`));

    // rescue --resume (auto-picks latest rescue session)
    const resumed = runCompanion(["rescue", "--resume", "follow up"], env, tmp);
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.match(resumed.stdout, new RegExp(`\\[resumed:${FAKE_SESSION_ID}\\]`));

    // status & result
    const status = runCompanion(["status"], env, tmp);
    assert.equal(status.status, 0);
    assert.match(status.stdout, /completed/);

    const result = runCompanion(["result"], env, tmp);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /follow up/);

    // background job + cancel
    const startedFile = path.join(tmp, "fake-claude.started");
    const bg = runCompanion(
      ["rescue", "--background", "--json", "slow task"],
      { ...env, FAKE_CLAUDE_DELAY_MS: "10000", FAKE_CLAUDE_STARTED_FILE: startedFile },
      tmp,
    );
    assert.equal(bg.status, 0, bg.stderr);
    const bgInfo = JSON.parse(bg.stdout);
    assert.equal(bgInfo.status, "running");
    assert.equal(waitForCondition(() => fs.existsSync(startedFile)), true);

    const cancel = runCompanion(["cancel", bgInfo.id], env, tmp);
    assert.equal(cancel.status, 0, cancel.stderr);
    assert.match(cancel.stdout, /Cancelled job/);
    assert.equal(fs.existsSync(path.join(stateDir, `${bgInfo.id}.handoff.json`)), false);
    const savedBg = JSON.parse(fs.readFileSync(path.join(stateDir, `${bgInfo.id}.json`), "utf8"));
    assert.equal("prompt" in savedBg, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("companion persists selected diagnostics and renders errors without duplicate prefix", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-err-e2e-"));
  const stateDir = path.join(tmp, "state");
  const fakeBin = createFakeClaude(tmp);
  const envelope = {
    type: "result",
    is_error: true,
    subtype: "error_max_budget_usd",
    errors: ["Error: Exceeded budget limit of $0.50"],
    terminal_reason: "budget_exhausted",
    permission_denials: [{ tool_name: "Bash", reason: "disallowed in plan mode" }],
    num_turns: 2,
    session_id: "fake-err-session",
    total_cost_usd: 0.51,
    duration_ms: 1200,
    usage: { input_tokens: 99999 },
    extra_raw_field: "must-not-persist",
  };
  const env = {
    CLAUDE_BIN: fakeBin,
    CLAUDE_PLUGIN_STATE_DIR: stateDir,
    FAKE_CLAUDE_STDOUT: JSON.stringify(envelope),
    FAKE_CLAUDE_EXIT: "1",
  };

  try {
    const res = runCompanion(["rescue", "expensive task"], env, tmp);
    assert.equal(res.status, 1);
    assert.match(res.stdout, /^Error: Exceeded budget limit of \$0\.50$/m);
    assert.doesNotMatch(res.stdout, /Error:\s*Error:/i);
    assert.doesNotMatch(res.stdout, /claude exited with code 1/);
    assert.match(res.stdout, /Permission denials:/);
    assert.match(res.stdout, /- Bash: disallowed in plan mode/);

    const jsonRes = runCompanion(["result", "--json"], env, tmp);
    assert.equal(jsonRes.status, 1);
    const job = JSON.parse(jsonRes.stdout);
    assert.equal(job.status, "failed");
    assert.equal(job.error, "Exceeded budget limit of $0.50");
    assert.deepEqual(job.errors, ["Error: Exceeded budget limit of $0.50"]);
    assert.equal(job.subtype, "error_max_budget_usd");
    assert.equal(job.terminalReason, "budget_exhausted");
    assert.deepEqual(job.permissionDenials, [{ tool_name: "Bash", reason: "disallowed in plan mode" }]);
    assert.equal(job.numTurns, 2);
    assert.equal("extra_raw_field" in job, false);
    assert.equal("usage" in job, false);
    assert.equal("raw" in job, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function createStreamFakeClaude(dir) {
  const jsPath = path.join(dir, "fake-stream-claude.mjs");
  fs.writeFileSync(
    jsPath,
    `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log(process.env.FAKE_CLAUDE_VERSION || "2.1.259 (Claude Code)");
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "status") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "oauth_token" }));
  process.exit(0);
}
if (process.env.FAKE_ARGS_FILE) {
  fs.writeFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify(args), "utf8");
}
const getFlag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const sessionId = getFlag("--resume") || getFlag("--session-id") || "${FAKE_SESSION_ID}";
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { stdin += c; });
process.stdin.on("end", () => {
  if (process.env.FAKE_STREAM_MODE === "live-hang") {
    process.stdout.write(JSON.stringify({
      type: "system",
      subtype: "init",
      model: "claude-sonnet-4-5",
      session_id: sessionId,
    }) + "\\n");
    process.stdout.write(JSON.stringify({
      type: "assistant",
      session_id: sessionId,
      total_cost_usd: 0.015,
      message: {
        model: "claude-sonnet-4-5",
        content: [
          { type: "text", text: "Partial work on auth.mjs" },
          { type: "tool_use", name: "Edit", input: { file_path: "auth.mjs" } },
        ],
      },
    }) + "\\n");
    setTimeout(() => process.exit(0), 15000);
    return;
  }
  if (process.env.FAKE_STREAM_MODE === "fail-no-result") {
    process.stdout.write(JSON.stringify({
      type: "assistant",
      session_id: sessionId,
      message: {
        model: "claude-sonnet-4-5",
        content: [{ type: "text", text: "Crashed after partial progress" }],
      },
    }) + "\\n");
    process.exit(1);
    return;
  }
  process.stdout.write(JSON.stringify({
    type: "system",
    subtype: "init",
    model: "claude-sonnet-4-5",
    session_id: sessionId,
  }) + "\\n");
  process.stdout.write(JSON.stringify({
    type: "assistant",
    session_id: sessionId,
    message: {
      model: "claude-sonnet-4-5",
      content: [{ type: "text", text: "Working on task" }],
    },
  }) + "\\n");
  process.stdout.write(JSON.stringify({
    type: "result",
    is_error: false,
    subtype: "success",
    session_id: sessionId,
    total_cost_usd: 0.02,
    duration_ms: 55,
    num_turns: 2,
    result: "Done: " + stdin.trim(),
  }) + "\\n");
});
`,
    "utf8",
  );
  if (process.platform === "win32") {
    const cmdPath = path.join(dir, "fake-stream-claude.cmd");
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, "utf8");
    return cmdPath;
  }
  fs.chmodSync(jsPath, 0o755);
  return jsPath;
}

function waitForCondition(fn, timeoutMs = 5000, intervalMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return true;
    const waitUntil = Date.now() + intervalMs;
    while (Date.now() < waitUntil) {
    }
  }
  return false;
}

test("rescue pre-assigns UUID session-id and name, forwards opt-in flags, and omits --session-id on resume", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-rsc-flags-"));
  const stateDir = path.join(tmp, "state");
  const argsFile = path.join(tmp, "args.json");
  const fakeBin = createStreamFakeClaude(tmp);
  const env = {
    CLAUDE_BIN: fakeBin,
    CLAUDE_PLUGIN_STATE_DIR: stateDir,
    FAKE_ARGS_FILE: argsFile,
    FAKE_CLAUDE_VERSION: "2.1.258 (Claude Code)",
  };
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  try {
    const res1 = runCompanion(
      [
        "rescue",
        "--allowedTools",
        "Bash(npm test),Read",
        "--max-turns",
        "4",
        "--worktree",
        "--json",
        "apply fix",
      ],
      env,
      tmp,
    );
    assert.equal(res1.status, 0, res1.stderr);
    const job1 = JSON.parse(res1.stdout);
    const args1 = JSON.parse(fs.readFileSync(argsFile, "utf8"));

    assert.match(job1.sessionId, uuidRe);
    assert.ok(args1.includes("--output-format") && args1[args1.indexOf("--output-format") + 1] === "stream-json");
    assert.ok(args1.includes("--verbose"));
    assert.equal(args1[args1.indexOf("--session-id") + 1], job1.sessionId);
    assert.equal(args1[args1.indexOf("--name") + 1], `agy:${job1.id}`);
    assert.equal(args1[args1.indexOf("--allowedTools") + 1], "Bash(npm test),Read");
    assert.equal(args1[args1.indexOf("--max-turns") + 1], "4");
    assert.ok(args1.includes("--worktree"));
    assert.equal(args1.includes("--permission-prompts"), false);

    const res2 = runCompanion(
      ["rescue", "--resume", job1.sessionId, "--fork-session", "--json", "follow up"],
      { ...env, FAKE_CLAUDE_VERSION: "2.1.259 (Claude Code)" },
      tmp,
    );
    assert.equal(res2.status, 0, res2.stderr);
    const job2 = JSON.parse(res2.stdout);
    const args2 = JSON.parse(fs.readFileSync(argsFile, "utf8"));

    assert.equal(job2.sessionId, job1.sessionId);
    assert.equal(args2.includes("--session-id"), false);
    assert.equal(args2[args2.indexOf("--resume") + 1], job1.sessionId);
    assert.equal(args2[args2.indexOf("--name") + 1], `agy:${job2.id}`);
    assert.ok(args2.includes("--fork-session"));
    assert.equal(args2[args2.indexOf("--permission-prompts") + 1], "none");

    const res3 = runCompanion(
      ["rescue", "--json", "check newer cli"],
      { ...env, FAKE_CLAUDE_VERSION: "2.1.353", FAKE_STREAM_MODE: "fail-no-result" },
      tmp,
    );
    assert.equal(res3.status, 1);
    const job3 = JSON.parse(res3.stdout);
    const args3 = JSON.parse(fs.readFileSync(argsFile, "utf8"));
    assert.equal(args3[args3.indexOf("--permission-prompts") + 1], "none");
    assert.match(job3.sessionId, uuidRe);
    assert.match(job3.result, /Crashed after partial progress/);
    assert.equal(job3.partialOutput, "Crashed after partial progress");
    const renderedFail = runCompanion(["result", job3.id], env, tmp);
    assert.match(renderedFail.stdout, new RegExp(`claude --resume ${job3.sessionId}`));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("background rescue persists live stream-json progress and cancel preserves partialOutput and sessionId", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-rsc-stream-"));
  const stateDir = path.join(tmp, "state");
  const fakeBin = createStreamFakeClaude(tmp);
  const env = {
    CLAUDE_BIN: fakeBin,
    CLAUDE_PLUGIN_STATE_DIR: stateDir,
    FAKE_STREAM_MODE: "live-hang",
    FAKE_CLAUDE_VERSION: "2.1.259 (Claude Code)",
  };

  let bgId = null;
  try {
    const bg = runCompanion(["rescue", "--background", "--json", "long refactor"], env, tmp);
    assert.equal(bg.status, 0, bg.stderr);
    const bgInfo = JSON.parse(bg.stdout);
    bgId = bgInfo.id;
    assert.equal(bgInfo.status, "running");

    const jobPath = path.join(stateDir, `${bgInfo.id}.json`);
    const sawProgress = waitForCondition(() => {
      try {
        const job = JSON.parse(fs.readFileSync(jobPath, "utf8"));
        return Boolean(job.progress && job.partialOutput && job.model && typeof job.costUsd === "number");
      } catch {
        return false;
      }
    }, 5000, 40);
    assert.equal(sawProgress, true, "expected live stream-json progress to be persisted");

    const status = runCompanion(["status"], env, tmp);
    assert.equal(status.status, 0, status.stderr);
    assert.match(status.stdout, /claude-sonnet-4-5/);
    assert.match(status.stdout, /\$0\.0150/);
    assert.match(status.stdout, /Tool: Edit/);

    const savedBeforeCancel = JSON.parse(fs.readFileSync(jobPath, "utf8"));
    const cancel = runCompanion(["cancel", bgInfo.id], env, tmp);
    assert.equal(cancel.status, 0, cancel.stderr);
    bgId = null;
    assert.equal(fs.existsSync(path.join(stateDir, `${bgInfo.id}.handoff.json`)), false);

    const savedAfterCancel = JSON.parse(fs.readFileSync(jobPath, "utf8"));
    assert.equal(savedAfterCancel.status, "cancelled");
    assert.equal(savedAfterCancel.sessionId, savedBeforeCancel.sessionId);
    assert.equal(savedAfterCancel.partialOutput, "Partial work on auth.mjs");
    assert.equal(savedAfterCancel.model, "claude-sonnet-4-5");
    assert.equal(savedAfterCancel.costUsd, 0.015);

    const result = runCompanion(["result", bgInfo.id], env, tmp);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Partial work on auth\.mjs/);
    assert.match(result.stdout, new RegExp(`claude --resume ${savedBeforeCancel.sessionId}`));
  } finally {
    if (bgId) {
      runCompanion(["cancel", bgId], env, tmp);
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("rescue --permission-mode bypassPermissions --background exits non-zero without creating job or handoff", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-bypass-bg-"));
  const stateDir = path.join(tmp, "state");
  const fakeBin = createFakeClaude(tmp);
  const env = {
    CLAUDE_BIN: fakeBin,
    CLAUDE_PLUGIN_STATE_DIR: stateDir,
    CLAUDE_PLUGIN_ALLOW_BYPASS: "0",
  };

  try {
    const res = runCompanion(
      ["rescue", "--permission-mode", "bypassPermissions", "--background", "--json", "blocked task"],
      env,
      tmp,
    );
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /CLAUDE_PLUGIN_ALLOW_BYPASS=1/);
    const entries = fs.existsSync(stateDir) ? fs.readdirSync(stateDir) : [];
    assert.deepEqual(entries, []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("review and adversarial-review reject --max-turns", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-max-turns-"));
  const stateDir = path.join(tmp, "state");
  const fakeBin = createFakeClaude(tmp);
  const env = { CLAUDE_BIN: fakeBin, CLAUDE_PLUGIN_STATE_DIR: stateDir };

  try {
    const rev = runCompanion(["review", "--max-turns", "2"], env, tmp);
    assert.notEqual(rev.status, 0);
    assert.match(rev.stderr, /--max-turns is only supported for rescue/);

    const adv = runCompanion(["adversarial-review", "--max-turns", "2", "check auth"], env, tmp);
    assert.notEqual(adv.status, 0);
    assert.match(adv.stderr, /--max-turns is only supported for rescue/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("result without ID returns newer cancelled job over older completed job", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-result-cancelled-"));
  const stateDir = path.join(tmp, "state");
  const startedFile = path.join(tmp, "started.txt");
  const fakeBin = createFakeClaude(tmp);
  const env = { CLAUDE_BIN: fakeBin, CLAUDE_PLUGIN_STATE_DIR: stateDir };

  try {
    const first = runCompanion(["rescue", "--json", "first completed"], env, tmp);
    assert.equal(first.status, 0, first.stderr);
    const firstJob = JSON.parse(first.stdout);
    assert.equal(firstJob.status, "completed");

    const bg = runCompanion(
      ["rescue", "--background", "--json", "to be cancelled"],
      { ...env, FAKE_CLAUDE_DELAY_MS: "10000", FAKE_CLAUDE_STARTED_FILE: startedFile },
      tmp,
    );
    assert.equal(bg.status, 0, bg.stderr);
    const bgJob = JSON.parse(bg.stdout);
    assert.equal(waitForCondition(() => fs.existsSync(startedFile), 5000, 25), true);

    const cancel = runCompanion(["cancel", bgJob.id], env, tmp);
    assert.equal(cancel.status, 0, cancel.stderr);

    const latest = runCompanion(["result"], env, tmp);
    assert.equal(latest.status, 0, latest.stderr);
    assert.match(latest.stdout, new RegExp(`Job: ${bgJob.id} \\(rescue\\) — cancelled`));
    const savedBg = JSON.parse(fs.readFileSync(path.join(stateDir, `${bgJob.id}.json`), "utf8"));
    assert.match(latest.stdout, new RegExp(`claude --resume ${savedBg.sessionId}`));

    const olderBgStarted = path.join(tmp, "older-started.txt");
    const olderBg = runCompanion(
      ["rescue", "--background", "--json", "older bg"],
      { ...env, FAKE_CLAUDE_DELAY_MS: "10000", FAKE_CLAUDE_STARTED_FILE: olderBgStarted },
      tmp,
    );
    assert.equal(olderBg.status, 0, olderBg.stderr);
    const olderBgJob = JSON.parse(olderBg.stdout);
    assert.equal(waitForCondition(() => fs.existsSync(olderBgStarted), 5000, 25), true);

    const newerCompleted = runCompanion(["rescue", "--json", "newer completed"], env, tmp);
    assert.equal(newerCompleted.status, 0, newerCompleted.stderr);

    const cancelOlder = runCompanion(["cancel", olderBgJob.id], env, tmp);
    assert.equal(cancelOlder.status, 0, cancelOlder.stderr);

    const latestAfterOlderCancel = runCompanion(["result"], env, tmp);
    assert.equal(latestAfterOlderCancel.status, 0, latestAfterOlderCancel.stderr);
    assert.match(latestAfterOlderCancel.stdout, new RegExp(`Job: ${olderBgJob.id} \\(rescue\\) — cancelled`));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("rescue rejects --fork-session without --resume or combined with --fresh", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-fork-guard-"));
  const stateDir = path.join(tmp, "state");
  const fakeBin = createFakeClaude(tmp);
  const env = { CLAUDE_BIN: fakeBin, CLAUDE_PLUGIN_STATE_DIR: stateDir };

  try {
    const noResume = runCompanion(["rescue", "--fork-session", "branch task"], env, tmp);
    assert.notEqual(noResume.status, 0);
    assert.match(noResume.stderr, /--fork-session requires --resume/);

    const withFresh = runCompanion(["rescue", "--resume", "--fresh", "--fork-session", "branch task"], env, tmp);
    assert.notEqual(withFresh.status, 0);
    assert.match(withFresh.stderr, /--fork-session requires --resume/);

    const entries = fs.existsSync(stateDir) ? fs.readdirSync(stateDir) : [];
    assert.deepEqual(entries, []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("bypassPermissions is rejected on review, adversarial-review, setup, and readonly rescue even when allowlisted", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-bypass-global-"));
  const stateDir = path.join(tmp, "state");
  const fakeBin = createFakeClaude(tmp);

  try {
    for (const allowBypass of ["0", "1"]) {
      const env = {
        CLAUDE_BIN: fakeBin,
        CLAUDE_PLUGIN_STATE_DIR: stateDir,
        CLAUDE_PLUGIN_ALLOW_BYPASS: allowBypass,
      };
      for (const args of [
        ["review", "--permission-mode", "bypassPermissions"],
        ["adversarial-review", "--permission-mode", "bypassPermissions", "focus"],
        ["setup", "--permission-mode", "bypassPermissions"],
        ["rescue", "--readonly", "--permission-mode", "bypassPermissions", "task"],
      ]) {
        const res = runCompanion(args, env, tmp);
        assert.notEqual(res.status, 0, `expected failure for ${args.join(" ")} (allow=${allowBypass})`);
        assert.match(res.stderr, /bypassPermissions/);
        assert.doesNotMatch(res.stderr, /CLAUDE_PLUGIN_ALLOW_BYPASS=1/);
      }
    }
    const entries = fs.existsSync(stateDir) ? fs.readdirSync(stateDir) : [];
    assert.deepEqual(entries, []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
