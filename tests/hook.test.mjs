import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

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
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("2.1.0"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true, authMethod: "oauth_token" })); process.exit(0); }
process.stdin.resume();
process.stdin.on("end", () => {
  console.log(JSON.stringify({
    type: "result",
    is_error: false,
    session_id: "gate-sess-1",
    result: process.env.FAKE_GATE_REPLY || "ALLOW: looks good",
  }));
});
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

test("stop-review-gate hook respects enable toggle, loop guard, terminationReason, and ALLOW/BLOCK", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-hook-"));
  const stateDir = path.join(tmp, "state");
  const repoDir = path.join(tmp, "repo");
  fs.mkdirSync(repoDir);
  const fakeBin = createFakeGateClaude(tmp);
  const baseEnv = { CLAUDE_BIN: fakeBin, CLAUDE_PLUGIN_STATE_DIR: stateDir };

  try {
    git(repoDir, "init");
    git(repoDir, "config", "user.email", "test@example.com");
    git(repoDir, "config", "user.name", "Test");
    fs.writeFileSync(path.join(repoDir, "index.js"), "export const x = 1;\n", "utf8");
    git(repoDir, "add", "index.js");
    git(repoDir, "commit", "-m", "init");
    fs.writeFileSync(path.join(repoDir, "index.js"), "export const x = 2;\n", "utf8");

    // Disabled by default -> no-op
    assert.deepEqual(
      runHook({ cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: false }, baseEnv, repoDir),
      {},
    );

    // Enable via setup
    const en = spawnSync(process.execPath, [COMPANION, "setup", "--enable-review-gate"], {
      cwd: repoDir,
      env: { ...process.env, ...baseEnv },
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(en.status, 0, en.stderr);
    assert.match(en.stdout, /ENABLED/);

    // Guard: continuationActive true -> skip to avoid loop
    assert.deepEqual(
      runHook({ cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: true }, baseEnv, repoDir),
      {},
    );

    // Guard: USER_CANCELED -> skip
    assert.deepEqual(
      runHook({ cwd: repoDir, terminationReason: "USER_CANCELED", continuationActive: false }, baseEnv, repoDir),
      {},
    );

    // BLOCK -> decision: "continue"
    const blocked = runHook(
      { cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: false, lastUserInput: "fix x" },
      { ...baseEnv, FAKE_GATE_REPLY: "BLOCK: index.js:1 breaks callers" },
      repoDir,
    );
    assert.equal(blocked.decision, "continue");
    assert.match(blocked.reason, /index\.js:1 breaks callers/);

    // ALLOW -> {}
    const allowed = runHook(
      { cwd: repoDir, terminationReason: "NO_TOOL_CALL", continuationActive: false },
      { ...baseEnv, FAKE_GATE_REPLY: "ALLOW: clean" },
      repoDir,
    );
    assert.deepEqual(allowed, {});

    // Disable via setup
    const dis = spawnSync(process.execPath, [COMPANION, "setup", "--disable-review-gate"], {
      cwd: repoDir,
      env: { ...process.env, ...baseEnv },
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(dis.status, 0);
    assert.match(dis.stdout, /DISABLED/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
