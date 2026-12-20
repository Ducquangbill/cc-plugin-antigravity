import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMPANION = path.resolve(__dirname, "..", "scripts", "claude-companion.mjs");

function git(cwd, ...args) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
}

test(
  "live contract: companion review runs against real claude binary",
  { skip: process.env.CLAUDE_CONTRACT_TEST !== "1" },
  () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-contract-"));
    const stateDir = path.join(tmp, "state");
    const repoDir = path.join(tmp, "repo");
    fs.mkdirSync(repoDir);

    try {
      git(repoDir, "init");
      git(repoDir, "config", "user.email", "test@example.com");
      git(repoDir, "config", "user.name", "Test");
      fs.writeFileSync(path.join(repoDir, "sum.js"), "export function sum(a, b) { return a + b; }\n", "utf8");
      git(repoDir, "add", "sum.js");
      git(repoDir, "commit", "-m", "init");
      fs.writeFileSync(path.join(repoDir, "sum.js"), "export function sum(a, b) { return a - b; }\n", "utf8");

      const env = { ...process.env, CLAUDE_PLUGIN_STATE_DIR: stateDir };
      delete env.CLAUDE_BIN;
      const res = spawnSync(process.execPath, [COMPANION, "review", "--max-budget-usd", "0.50"], {
        cwd: repoDir,
        env,
        encoding: "utf8",
        windowsHide: true,
        timeout: 120000,
      });

      assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
      assert.match(res.stdout, /Verdict:\s*(approve|needs-attention)/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  },
);
