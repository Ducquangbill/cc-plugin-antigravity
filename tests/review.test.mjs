import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMPANION = path.resolve(__dirname, "..", "scripts", "claude-companion.mjs");
const SCHEMA_PATH = path.resolve(__dirname, "..", "schemas", "review-output.schema.json");

function git(cwd, ...args) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
}

function createReviewFakeClaude(dir) {
  const jsPath = path.join(dir, "fake-review-claude.mjs");
  fs.writeFileSync(
    jsPath,
    `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
if (process.env.FAKE_ARGS_LOG) {
  fs.appendFileSync(process.env.FAKE_ARGS_LOG, JSON.stringify(args) + "\\n", "utf8");
}
if (args[0] === "--version") {
  console.log("2.1.100 (Fake Claude)");
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "status") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "oauth_token" }));
  process.exit(0);
}
const schemaIdx = args.indexOf("--json-schema");
if (schemaIdx < 0 || !args[schemaIdx + 1]) {
  process.stderr.write("Error: missing --json-schema");
  process.exit(1);
}
let schema;
try {
  schema = JSON.parse(args[schemaIdx + 1]);
} catch {
  process.stderr.write("Error: --json-schema is not valid JSON");
  process.exit(1);
}
if (Object.prototype.hasOwnProperty.call(schema, "$schema")) {
  process.stderr.write("Error: --json-schema is not a valid JSON Schema");
  process.exit(1);
}
process.stdin.resume();
process.stdin.on("end", () => {
  console.log(JSON.stringify({
    type: "result",
    is_error: false,
    session_id: "rev-sess-001",
    total_cost_usd: 0.01,
    duration_ms: 50,
    structured_output: {
      verdict: "needs-attention",
      summary: "Found one issue",
      findings: [
        {
          severity: "high",
          title: "Missing null check",
          detail: "Value may be undefined",
          file: "app.js",
          line: 1,
          suggestion: "Guard before reading",
        },
      ],
      next_steps: ["Add guard"],
    },
  }));
});
`,
    "utf8",
  );
  if (process.platform === "win32") {
    const cmdPath = path.join(dir, "fake-review-claude.cmd");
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

test("review and adversarial-review strip $schema at runtime while keeping it in schema file", () => {
  const sourceSchema = JSON.parse(fs.readFileSync(SCHEMA_PATH, "utf8"));
  assert.equal(sourceSchema.$schema, "https://json-schema.org/draft/2020-12/schema");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-rev-e2e-"));
  const stateDir = path.join(tmp, "state");
  const repoDir = path.join(tmp, "repo");
  fs.mkdirSync(repoDir);
  const fakeBin = createReviewFakeClaude(tmp);
  const env = { CLAUDE_BIN: fakeBin, CLAUDE_PLUGIN_STATE_DIR: stateDir };

  try {
    git(repoDir, "init");
    git(repoDir, "config", "user.email", "test@example.com");
    git(repoDir, "config", "user.name", "Test");
    fs.writeFileSync(path.join(repoDir, "app.js"), "export const x = 1;\n", "utf8");
    git(repoDir, "add", "app.js");
    git(repoDir, "commit", "-m", "init");
    fs.writeFileSync(path.join(repoDir, "app.js"), "export const x = 2;\n", "utf8");

    const std = runCompanion(["review"], env, repoDir);
    assert.equal(std.status, 0, `${std.stdout}\n${std.stderr}`);
    assert.match(std.stdout, /Verdict: needs-attention/);
    assert.match(std.stdout, /\[HIGH\] app\.js:1/);
    assert.match(std.stdout, /Missing null check/);

    const adv = runCompanion(["adversarial-review", "check edge cases"], env, repoDir);
    assert.equal(adv.status, 0, `${adv.stdout}\n${adv.stderr}`);
    assert.match(adv.stdout, /Verdict: needs-attention/);
    assert.match(adv.stdout, /\[HIGH\] app\.js:1/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("review and adversarial-review pass OAuth-safe isolation flags and deny Bash without --bare", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-rev-iso-"));
  const stateDir = path.join(tmp, "state");
  const repoDir = path.join(tmp, "repo");
  const argsLog = path.join(tmp, "args.jsonl");
  fs.mkdirSync(repoDir);
  const fakeBin = createReviewFakeClaude(tmp);
  const env = {
    CLAUDE_BIN: fakeBin,
    CLAUDE_PLUGIN_STATE_DIR: stateDir,
    FAKE_ARGS_LOG: argsLog,
  };

  try {
    git(repoDir, "init");
    git(repoDir, "config", "user.email", "test@example.com");
    git(repoDir, "config", "user.name", "Test");
    fs.writeFileSync(path.join(repoDir, "app.js"), "export const x = 1;\n", "utf8");
    git(repoDir, "add", "app.js");
    git(repoDir, "commit", "-m", "init");
    fs.writeFileSync(path.join(repoDir, "app.js"), "export const x = 2;\n", "utf8");

    const std = runCompanion(["review"], env, repoDir);
    assert.equal(std.status, 0, `${std.stdout}\n${std.stderr}`);

    const adv = runCompanion(["adversarial-review", "check security"], env, repoDir);
    assert.equal(adv.status, 0, `${adv.stdout}\n${adv.stderr}`);

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));

    assert.equal(calls.length, 2);
    for (const argv of calls) {
      assert.equal(argv.includes("--strict-mcp-config"), true);
      assert.equal(argv.includes("--disable-slash-commands"), true);
      assert.equal(argv.includes("--exclude-dynamic-system-prompt-sections"), true);
      assert.equal(argv.includes("--bare"), false);

      const permIdx = argv.indexOf("--permission-mode");
      assert.ok(permIdx >= 0);
      assert.equal(argv[permIdx + 1], "plan");

      const denyIdx = argv.indexOf("--disallowedTools");
      assert.ok(denyIdx >= 0);
      assert.equal(argv[denyIdx + 1], "Bash,Edit,Write,NotebookEdit");
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
