import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { resolveGateTimeoutMs } from "../scripts/stop-review-gate-hook.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMPANION = path.resolve(__dirname, "..", "scripts", "claude-companion.mjs");
const HOOK = path.resolve(__dirname, "..", "scripts", "stop-review-gate-hook.mjs");

function git(cwd, ...args) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
}

function createFakeGateClaude(dir) {
  const jsPath = path.join(dir, "fake-gate-claude.mjs");
  fs.writeFileSync(
    jsPath,
    `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("2.1.0"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true, authMethod: "oauth_token" })); process.exit(0); }
const logFile = process.env.FAKE_GATE_LOG;
if (logFile) {
  fs.appendFileSync(logFile, JSON.stringify({ args }) + "\\n", "utf8");
}
const sleepMs = Number(process.env.FAKE_GATE_SLEEP_MS || 0);
const marker = process.env.FAKE_GATE_MARKER;
if (sleepMs > 0) {
  setTimeout(() => {
    if (marker) fs.writeFileSync(marker, "completed", "utf8");
    console.log(JSON.stringify({
      type: "result",
      is_error: false,
      session_id: "gate-sess-slow",
      structured_output: { decision: "block", reason: "too late" },
    }));
  }, sleepMs);
} else {
  process.stdin.resume();
  process.stdin.on("end", () => {
    const raw = process.env.FAKE_GATE_OUTPUT;
    const output = raw ? JSON.parse(raw) : { decision: "allow", reason: "looks good" };
    console.log(JSON.stringify({
      type: "result",
      is_error: false,
      session_id: "gate-sess-1",
      structured_output: output,
    }));
  });
}
`,
    "utf8",
  );
  if (process.platform === "win32") {
    const cmdPath = path.join(dir, "fake-gate-claude.cmd");
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, "utf8");
    return cmdPath;
  }
  fs.chmodSync(jsPath, 0o755);
  return jsPath;
}

function readCalls(logFile) {
  if (!fs.existsSync(logFile)) return [];
  const raw = fs.readFileSync(logFile, "utf8").trim();
  if (!raw) return [];
  return raw.split(/\r?\n/).map((line) => JSON.parse(line));
}

function runHook(payload, env, cwd) {
  const res = spawnSync(process.execPath, [HOOK], {
    cwd,
    input: JSON.stringify(payload),
    env: { ...process.env, ...env },
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout.trim());
}

function initDirtyRepo(repoDir) {
  fs.mkdirSync(repoDir, { recursive: true });
  git(repoDir, "init");
  git(repoDir, "config", "user.email", "test@example.com");
  git(repoDir, "config", "user.name", "Test");
  fs.writeFileSync(path.join(repoDir, "index.js"), "export const x = 1;\n", "utf8");
  git(repoDir, "add", "index.js");
  git(repoDir, "commit", "-m", "init");
  fs.writeFileSync(path.join(repoDir, "index.js"), "export const x = 2;\n", "utf8");
}

function flagValue(args, name) {
  const idx = args.indexOf(name);
  assert.ok(idx >= 0, `expected flag ${name} in ${JSON.stringify(args)}`);
  return args[idx + 1];
}

test("stop-review-gate hook enforces all skip guards without invoking Claude", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-hook-guards-"));
  const stateDir = path.join(tmp, "state");
  const repoDir = path.join(tmp, "repo");
  const logFile = path.join(tmp, "calls.jsonl");
  const fakeBin = createFakeGateClaude(tmp);
  const baseEnv = { CLAUDE_BIN: fakeBin, CLAUDE_PLUGIN_STATE_DIR: stateDir, FAKE_GATE_LOG: logFile };

  try {
    initDirtyRepo(repoDir);

    assert.deepEqual(
      runHook({ cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: false, fullyIdle: true }, baseEnv, repoDir),
      {},
    );
    assert.equal(readCalls(logFile).length, 0);

    const en = spawnSync(process.execPath, [COMPANION, "setup", "--enable-review-gate"], {
      cwd: repoDir,
      env: { ...process.env, ...baseEnv },
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(en.status, 0, `${en.stdout}\n${en.stderr}`);
    assert.match(en.stdout, /ENABLED/);

    assert.deepEqual(
      runHook({ cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: false, fullyIdle: false }, baseEnv, repoDir),
      {},
    );
    assert.deepEqual(
      runHook({ cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: false }, baseEnv, repoDir),
      {},
    );
    assert.deepEqual(
      runHook({ cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: true, fullyIdle: true }, baseEnv, repoDir),
      {},
    );
    assert.deepEqual(
      runHook(
        {
          cwd: repoDir,
          terminationReason: "NO_TOOL_CALL",
          continuationActive: false,
          fullyIdle: true,
          rootConversationId: "root-1",
          conversationId: "sub-2",
        },
        baseEnv,
        repoDir,
      ),
      {},
    );
    assert.deepEqual(
      runHook({ cwd: repoDir, terminationReason: "USER_CANCELED", continuationActive: false, fullyIdle: true }, baseEnv, repoDir),
      {},
    );
    assert.deepEqual(
      runHook({ cwd: repoDir, continuationActive: false, fullyIdle: true }, baseEnv, repoDir),
      {},
    );
    assert.equal(readCalls(logFile).length, 0);

    const topLevel = runHook(
      {
        cwd: repoDir,
        terminationReason: "NO_TOOL_CALL",
        continuationActive: false,
        fullyIdle: true,
        rootConversationId: "root-1",
        conversationId: "root-1",
      },
      baseEnv,
      repoDir,
    );
    assert.deepEqual(topLevel, {});
    assert.equal(readCalls(logFile).length, 1);

    const dis = spawnSync(process.execPath, [COMPANION, "setup", "--disable-review-gate"], {
      cwd: repoDir,
      env: { ...process.env, ...baseEnv },
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(dis.status, 0, dis.stderr);
    assert.match(dis.stdout, /DISABLED/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stop-review-gate hook deduplicates by diff hash, passes isolation flags, and handles structured output", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-hook-run-"));
  const stateDir = path.join(tmp, "state");
  const repoDir = path.join(tmp, "repo");
  const logFile = path.join(tmp, "calls.jsonl");
  const fakeBin = createFakeGateClaude(tmp);
  const baseEnv = { CLAUDE_BIN: fakeBin, CLAUDE_PLUGIN_STATE_DIR: stateDir, FAKE_GATE_LOG: logFile };

  try {
    initDirtyRepo(repoDir);

    const en = spawnSync(process.execPath, [COMPANION, "setup", "--enable-review-gate"], {
      cwd: repoDir,
      env: { ...process.env, ...baseEnv },
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(en.status, 0, `${en.stdout}\n${en.stderr}`);
    assert.match(en.stdout, /Gate model:\s+\(default\)/);
    assert.match(en.stdout, /Gate budget:\s+\$0\.25/);

    const blocked = runHook(
      { cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: false, fullyIdle: true, lastUserInput: "fix x" },
      { ...baseEnv, FAKE_GATE_OUTPUT: JSON.stringify({ decision: "block", reason: "index.js:1 breaks callers" }) },
      repoDir,
    );
    assert.equal(blocked.decision, "continue");
    assert.equal(
      blocked.reason,
      "Claude review gate blocked stop — fix these issues first: index.js:1 breaks callers",
    );

    const firstCalls = readCalls(logFile);
    assert.equal(firstCalls.length, 1);
    const args1 = firstCalls[0].args;
    assert.equal(args1.includes("--bare"), false);
    assert.equal(flagValue(args1, "--permission-mode"), "plan");
    const disallowed = flagValue(args1, "--disallowedTools").split(",");
    for (const tool of ["Bash", "Edit", "Write", "NotebookEdit"]) {
      assert.ok(disallowed.includes(tool), `expected ${tool} in --disallowedTools`);
    }
    assert.ok(args1.includes("--strict-mcp-config"));
    assert.ok(args1.includes("--disable-slash-commands"));
    assert.ok(args1.includes("--exclude-dynamic-system-prompt-sections"));
    assert.ok(args1.includes("--no-session-persistence"));
    assert.equal(flagValue(args1, "--max-turns"), "4");
    assert.equal(flagValue(args1, "--max-budget-usd"), "0.25");
    assert.equal(args1.includes("--model"), false);

    const schema = JSON.parse(flagValue(args1, "--json-schema"));
    assert.equal("$schema" in schema, false);
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.required, ["decision", "reason"]);
    assert.deepEqual(schema.properties.decision.enum, ["allow", "block"]);

    const deduped = runHook(
      { cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: false, fullyIdle: true },
      { ...baseEnv, FAKE_GATE_OUTPUT: JSON.stringify({ decision: "block", reason: "should not run" }) },
      repoDir,
    );
    assert.deepEqual(deduped, {});
    assert.equal(readCalls(logFile).length, 1);

    const cfgSetup = spawnSync(
      process.execPath,
      [COMPANION, "setup", "--gate-model", "haiku", "--gate-max-budget-usd", "0.4"],
      {
        cwd: repoDir,
        env: { ...process.env, ...baseEnv },
        encoding: "utf8",
        windowsHide: true,
      },
    );
    assert.equal(cfgSetup.status, 0, cfgSetup.stderr);
    assert.match(cfgSetup.stdout, /Gate model:\s+haiku/);
    assert.match(cfgSetup.stdout, /Gate budget:\s+\$0\.40/);

    const savedConfig = JSON.parse(fs.readFileSync(path.join(stateDir, "config.json"), "utf8"));
    assert.equal(savedConfig.gateModel, "haiku");
    assert.equal(savedConfig.gateMaxBudgetUsd, 0.4);

    fs.writeFileSync(path.join(repoDir, "index.js"), "export const x = 3;\n", "utf8");
    const allowed = runHook(
      { cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: false, fullyIdle: true },
      { ...baseEnv, FAKE_GATE_OUTPUT: JSON.stringify({ decision: "allow", reason: "clean" }) },
      repoDir,
    );
    assert.deepEqual(allowed, {});

    const secondCalls = readCalls(logFile);
    assert.equal(secondCalls.length, 2);
    assert.equal(flagValue(secondCalls[1].args, "--model"), "haiku");
    assert.equal(flagValue(secondCalls[1].args, "--max-budget-usd"), "0.4");

    const dedupedAfterAllow = runHook(
      { cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: false, fullyIdle: true },
      { ...baseEnv, FAKE_GATE_OUTPUT: JSON.stringify({ decision: "block", reason: "should skip" }) },
      repoDir,
    );
    assert.deepEqual(dedupedAfterAllow, {});
    assert.equal(readCalls(logFile).length, 2);

    fs.writeFileSync(path.join(repoDir, "extra.js"), "export const y = 1;\n", "utf8");
    const invalidOut = runHook(
      { cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: false, fullyIdle: true },
      { ...baseEnv, FAKE_GATE_OUTPUT: JSON.stringify({ decision: "maybe", reason: "unsure" }) },
      repoDir,
    );
    assert.deepEqual(invalidOut, {});
    assert.equal(readCalls(logFile).length, 3);

    const retried = runHook(
      { cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: false, fullyIdle: true },
      { ...baseEnv, FAKE_GATE_OUTPUT: JSON.stringify({ decision: "block", reason: "extra.js:1 missing export" }) },
      repoDir,
    );
    assert.equal(retried.decision, "continue");
    assert.match(retried.reason, /extra\.js:1 missing export/);
    assert.equal(readCalls(logFile).length, 4);

    fs.writeFileSync(path.join(repoDir, "extra.js"), "export const y = 2;\n", "utf8");
    const afterUntrackedEdit = runHook(
      { cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: false, fullyIdle: true },
      { ...baseEnv, FAKE_GATE_OUTPUT: JSON.stringify({ decision: "allow", reason: "updated untracked file" }) },
      repoDir,
    );
    assert.deepEqual(afterUntrackedEdit, {});
    assert.equal(readCalls(logFile).length, 5);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stop-review-gate hook detects changes beyond truncated diff window", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-hook-trunc-"));
  const stateDir = path.join(tmp, "state");
  const repoDir = path.join(tmp, "repo");
  const logFile = path.join(tmp, "calls.jsonl");
  const fakeBin = createFakeGateClaude(tmp);
  const baseEnv = { CLAUDE_BIN: fakeBin, CLAUDE_PLUGIN_STATE_DIR: stateDir, FAKE_GATE_LOG: logFile };

  try {
    initDirtyRepo(repoDir);
    const en = spawnSync(process.execPath, [COMPANION, "setup", "--enable-review-gate"], {
      cwd: repoDir,
      env: { ...process.env, ...baseEnv },
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(en.status, 0, `${en.stdout}\n${en.stderr}`);

    const bigLines = Array.from({ length: 1500 }, (_, i) => `line-${i}-${"x".repeat(90)}`).join("\n");
    fs.writeFileSync(path.join(repoDir, "a-big.txt"), "", "utf8");
    fs.writeFileSync(path.join(repoDir, "z-tail.txt"), "first\n", "utf8");
    git(repoDir, "add", "a-big.txt", "z-tail.txt");
    git(repoDir, "commit", "-m", "add big and tail");
    fs.writeFileSync(path.join(repoDir, "a-big.txt"), `${bigLines}\n`, "utf8");
    fs.writeFileSync(path.join(repoDir, "z-tail.txt"), "second\n", "utf8");

    runHook(
      { cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: false, fullyIdle: true },
      { ...baseEnv, FAKE_GATE_OUTPUT: JSON.stringify({ decision: "allow", reason: "first big" }) },
      repoDir,
    );
    assert.equal(readCalls(logFile).length, 1);

    fs.writeFileSync(path.join(repoDir, "z-tail.txt"), "third\n", "utf8");
    runHook(
      { cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: false, fullyIdle: true },
      { ...baseEnv, FAKE_GATE_OUTPUT: JSON.stringify({ decision: "allow", reason: "second big" }) },
      repoDir,
    );
    assert.equal(readCalls(logFile).length, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stop-review-gate hook fails open and kills child on timeout", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-hook-timeout-"));
  const stateDir = path.join(tmp, "state");
  const repoDir = path.join(tmp, "repo");
  const logFile = path.join(tmp, "calls.jsonl");
  const markerFile = path.join(tmp, "late.txt");
  const fakeBin = createFakeGateClaude(tmp);
  const baseEnv = {
    CLAUDE_BIN: fakeBin,
    CLAUDE_PLUGIN_STATE_DIR: stateDir,
    FAKE_GATE_LOG: logFile,
    FAKE_GATE_SLEEP_MS: "6000",
    FAKE_GATE_MARKER: markerFile,
    CLAUDE_GATE_TIMEOUT_MS: "300",
  };

  try {
    initDirtyRepo(repoDir);
    const en = spawnSync(process.execPath, [COMPANION, "setup", "--enable-review-gate"], {
      cwd: repoDir,
      env: { ...process.env, ...baseEnv },
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(en.status, 0, `${en.stdout}\n${en.stderr}`);

    const started = Date.now();
    const res = runHook(
      { cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: false, fullyIdle: true },
      baseEnv,
      repoDir,
    );
    const elapsed = Date.now() - started;

    assert.deepEqual(res, {});
    assert.equal(readCalls(logFile).length, 1);
    assert.ok(elapsed < 4500, `expected timeout fail-open quickly, took ${elapsed}ms`);
    assert.equal(fs.existsSync(markerFile), false);

    const savedConfig = JSON.parse(fs.readFileSync(path.join(stateDir, "config.json"), "utf8"));
    assert.equal(savedConfig.lastReviewedDiffHash, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("resolveGateTimeoutMs falls back to 120000ms for non-positive or invalid values", () => {
  assert.equal(resolveGateTimeoutMs(undefined), 120_000);
  assert.equal(resolveGateTimeoutMs(""), 120_000);
  assert.equal(resolveGateTimeoutMs("0"), 120_000);
  assert.equal(resolveGateTimeoutMs("-1"), 120_000);
  assert.equal(resolveGateTimeoutMs("NaN"), 120_000);
  assert.equal(resolveGateTimeoutMs("300"), 300);
});
