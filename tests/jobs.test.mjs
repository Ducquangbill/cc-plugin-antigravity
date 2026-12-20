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
    const bg = runCompanion(
      ["rescue", "--background", "--json", "slow task"],
      { ...env, FAKE_CLAUDE_DELAY_MS: "10000" },
      tmp,
    );
    assert.equal(bg.status, 0, bg.stderr);
    const bgInfo = JSON.parse(bg.stdout);
    assert.equal(bgInfo.status, "running");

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
