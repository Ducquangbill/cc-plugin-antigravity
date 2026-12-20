import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { buildSpawnInvocation, checkClaudeSetup, resolveClaudeBin, runClaude } from "../scripts/lib/claude.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.resolve(__dirname, "..", "schemas", "review-output.schema.json");
const CLAUDE_MOD_URL = new URL("../scripts/lib/claude.mjs", import.meta.url).href;

test("resolveClaudeBin prefers CLAUDE_BIN and resolves claude.exe ahead of .cmd/.bat across all PATH entries on win32", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-winbin-"));
  const dirCmd = path.join(tmp, "cmd-first");
  const dirExe = path.join(tmp, "exe-second");
  const dirBat = path.join(tmp, "bat-only");
  const dirEmpty = path.join(tmp, "empty");
  fs.mkdirSync(dirCmd);
  fs.mkdirSync(dirExe);
  fs.mkdirSync(dirBat);
  fs.mkdirSync(dirEmpty);

  const cmdFile = path.join(dirCmd, "claude.cmd");
  const exeFile = path.join(dirExe, "claude.exe");
  const batFile = path.join(dirBat, "claude.bat");
  fs.writeFileSync(cmdFile, "@echo off\r\n", "utf8");
  fs.writeFileSync(exeFile, "", "utf8");
  fs.writeFileSync(batFile, "@echo off\r\n", "utf8");

  try {
    assert.equal(
      resolveClaudeBin({ CLAUDE_BIN: "C:\\custom\\claude.exe", PATH: `${dirCmd};${dirExe}` }, "win32"),
      "C:\\custom\\claude.exe",
    );

    assert.equal(
      resolveClaudeBin({ PATH: `${dirCmd};${dirExe}` }, "win32"),
      path.win32.join(dirExe, "claude.exe"),
    );

    assert.equal(
      resolveClaudeBin({ PATH: `${dirCmd};${dirBat}` }, "win32"),
      path.win32.join(dirCmd, "claude.cmd"),
    );

    assert.equal(
      resolveClaudeBin({ PATH: dirBat }, "win32"),
      path.win32.join(dirBat, "claude.bat"),
    );

    assert.equal(
      resolveClaudeBin({ Path: `"${dirCmd}";${dirEmpty}` }, "win32"),
      path.win32.join(dirCmd, "claude.cmd"),
    );

    assert.equal(resolveClaudeBin({ PATH: dirEmpty }, "win32"), "claude");
    assert.equal(resolveClaudeBin({ PATH: `${dirCmd};${dirExe}` }, "linux"), "claude");
    assert.equal(resolveClaudeBin({ CLAUDE_BIN: "/usr/local/bin/claude" }, "linux"), "/usr/local/bin/claude");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("buildSpawnInvocation avoids shell:true and wraps .cmd/.bat safely on win32", () => {
  const cmdInv = buildSpawnInvocation("C:\\tools\\claude.cmd", ["-p", "--model", "sonnet"], "win32");
  assert.match(cmdInv.command, /cmd\.exe$/i);
  assert.equal(cmdInv.args[0], "/d");
  assert.equal(cmdInv.args[1], "/s");
  assert.equal(cmdInv.args[2], "/c");
  assert.equal(cmdInv.options.shell, false);
  assert.equal(cmdInv.options.windowsVerbatimArguments, true);

  const batInv = buildSpawnInvocation("C:\\tools\\claude.bat", ["--version"], "win32");
  assert.equal(batInv.options.shell, false);
  assert.equal(batInv.options.windowsVerbatimArguments, true);

  const exeInv = buildSpawnInvocation("C:\\tools\\claude.exe", ["--version"], "win32");
  assert.equal(exeInv.command, "C:\\tools\\claude.exe");
  assert.deepEqual(exeInv.args, ["--version"]);
  assert.equal(exeInv.options.shell, false);

  const posixInv = buildSpawnInvocation("/usr/bin/claude.cmd", ["--version"], "linux");
  assert.equal(posixInv.command, "/usr/bin/claude.cmd");
  assert.deepEqual(posixInv.args, ["--version"]);
  assert.equal(posixInv.options.shell, false);
});

test("win32 .cmd shim receives full JSON schema intact without injection or DEP0190", { skip: process.platform !== "win32" }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-cmd-shim-"));
  const shimDir = path.join(tmp, "dir with spaces");
  fs.mkdirSync(shimDir);
  const markerPath = path.join(tmp, "injected.txt");
  const jsPath = path.join(shimDir, "fake-claude.mjs");
  const cmdPath = path.join(shimDir, "fake claude.cmd");

  fs.writeFileSync(
    jsPath,
    `const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("2.1.0 (Fake Shim)");
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "status") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "oauth_token" }));
  process.exit(0);
}
process.stdin.resume();
process.stdin.on("end", () => {
  console.log(JSON.stringify({
    type: "result",
    is_error: false,
    session_id: "550e8400-e29b-41d4-a716-446655440000",
    result: JSON.stringify(args),
  }));
});
`,
    "utf8",
  );
  fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, "utf8");

  const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, "utf8"));
  const prevBin = process.env.CLAUDE_BIN;

  try {
    process.env.CLAUDE_BIN = cmdPath;

    const setup = checkClaudeSetup(tmp);
    assert.equal(setup.installed, true, setup.error);
    assert.equal(setup.authenticated, true, setup.error);
    assert.equal(setup.version, "2.1.0 (Fake Shim)");

    const hostile = [
      `x" & echo PWN > "${markerPath}" & "y`,
      "a | echo PWN",
      "b & echo PWN",
      "c > nul",
      "d < nul",
      "(foo)^%PATH%!PATHEXT!",
      "trail\\",
    ];

    const res = await runClaude({
      prompt: "test",
      cwd: tmp,
      model: "sonnet",
      disallowedTools: hostile,
      jsonSchema: schema,
    });

    assert.equal(res.ok, true, res.error);
    assert.equal(fs.existsSync(markerPath), false, "shell injection created marker file");

    const receivedArgs = JSON.parse(res.result);
    const schemaIdx = receivedArgs.indexOf("--json-schema");
    assert.ok(schemaIdx >= 0, "missing --json-schema");
    const { $schema: _omitted, ...expectedSchema } = schema;
    assert.deepEqual(JSON.parse(receivedArgs[schemaIdx + 1]), expectedSchema);

    const toolsIdx = receivedArgs.indexOf("--disallowedTools");
    assert.ok(toolsIdx >= 0, "missing --disallowedTools");
    assert.equal(receivedArgs[toolsIdx + 1], hostile.join(","));

    const depCheck = spawnSync(
      process.execPath,
      [
        "--throw-deprecation",
        "--input-type=module",
        "-e",
        `import { runClaude } from ${JSON.stringify(CLAUDE_MOD_URL)};
const r = await runClaude({ prompt: "hi", cwd: ${JSON.stringify(tmp)}, jsonSchema: ${JSON.stringify(schema)} });
if (!r.ok) throw new Error(r.error);`,
      ],
      { env: { ...process.env, CLAUDE_BIN: cmdPath }, encoding: "utf8", windowsHide: true },
    );
    assert.equal(depCheck.status, 0, depCheck.stderr);
    assert.doesNotMatch(depCheck.stderr, /DEP0190/);
  } finally {
    if (prevBin === undefined) {
      delete process.env.CLAUDE_BIN;
    } else {
      process.env.CLAUDE_BIN = prevBin;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
