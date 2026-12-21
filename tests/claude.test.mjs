import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildClaudeArgs,
  createStreamJsonParser,
  parseClaudeJsonOutput,
  runClaude,
  supportsPermissionPromptsFlag,
} from "../scripts/lib/claude.mjs";
import { renderJobResult, renderStatusList } from "../scripts/lib/render.mjs";

const VALID_UUID = "550e8400-e29b-41d4-a716-446655440000";

test("buildClaudeArgs constructs valid flags and validates enums", () => {
  const args = buildClaudeArgs({
    model: "sonnet",
    effort: "high",
    permissionMode: "plan",
    disallowedTools: ["Edit", "Write"],
    resume: VALID_UUID,
    maxBudgetUsd: "2.5",
    maxTurns: 4,
  });

  assert.deepEqual(args, [
    "-p",
    "--output-format",
    "json",
    "--model",
    "sonnet",
    "--effort",
    "high",
    "--permission-mode",
    "plan",
    "--disallowedTools",
    "Edit,Write",
    "--resume",
    VALID_UUID,
    "--max-budget-usd",
    "2.5",
    "--max-turns",
    "4",
  ]);
  assert.equal(args.includes("--bare"), false);

  assert.throws(() => buildClaudeArgs({ effort: "turbo" }), /Invalid --effort/);
  assert.throws(() => buildClaudeArgs({ permissionMode: "yolo" }), /Invalid --permission-mode/);
  assert.throws(() => buildClaudeArgs({ model: "sonnet;rm -rf /" }), /Invalid --model/);
  assert.throws(() => buildClaudeArgs({ resume: "sess-abc" }), /Invalid --resume/);
  assert.throws(() => buildClaudeArgs({ maxBudgetUsd: 0 }), /Invalid --max-budget-usd/);
  assert.throws(() => buildClaudeArgs({ maxBudgetUsd: -2 }), /Invalid --max-budget-usd/);
  assert.throws(() => buildClaudeArgs({ maxBudgetUsd: "Infinity" }), /Invalid --max-budget-usd/);
  assert.throws(() => buildClaudeArgs({ maxTurns: 0 }), /Invalid --max-turns/);
  assert.throws(() => buildClaudeArgs({ maxTurns: 1.5 }), /Invalid --max-turns/);
  assert.throws(() => buildClaudeArgs({ maxTurns: "bad" }), /Invalid --max-turns/);
});

test("buildClaudeArgs emits OAuth-safe isolation flags only when enabled and never passes --bare", () => {
  const isolated = buildClaudeArgs({
    strictMcpConfig: true,
    disableSlashCommands: true,
    excludeDynamicSystemPromptSections: true,
    bare: true,
  });

  assert.deepEqual(isolated, [
    "-p",
    "--output-format",
    "json",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--exclude-dynamic-system-prompt-sections",
  ]);
  assert.equal(isolated.includes("--bare"), false);

  const disabled = buildClaudeArgs({
    strictMcpConfig: false,
    disableSlashCommands: false,
    excludeDynamicSystemPromptSections: false,
    noSessionPersistence: false,
  });

  assert.deepEqual(disabled, ["-p", "--output-format", "json"]);

  const noPersist = buildClaudeArgs({ noSessionPersistence: true });
  assert.deepEqual(noPersist, ["-p", "--output-format", "json", "--no-session-persistence"]);
});

test("buildClaudeArgs blocks bypassPermissions unless CLAUDE_PLUGIN_ALLOW_BYPASS=1", () => {
  const prev = process.env.CLAUDE_PLUGIN_ALLOW_BYPASS;
  try {
    delete process.env.CLAUDE_PLUGIN_ALLOW_BYPASS;
    assert.throws(
      () => buildClaudeArgs({ permissionMode: "bypassPermissions" }),
      /CLAUDE_PLUGIN_ALLOW_BYPASS=1/,
    );

    process.env.CLAUDE_PLUGIN_ALLOW_BYPASS = "0";
    assert.throws(
      () => buildClaudeArgs({ permissionMode: "bypassPermissions" }),
      /CLAUDE_PLUGIN_ALLOW_BYPASS=1/,
    );

    process.env.CLAUDE_PLUGIN_ALLOW_BYPASS = "1";
    assert.deepEqual(buildClaudeArgs({ permissionMode: "bypassPermissions" }), [
      "-p",
      "--output-format",
      "json",
      "--permission-mode",
      "bypassPermissions",
    ]);
  } finally {
    if (prev === undefined) {
      delete process.env.CLAUDE_PLUGIN_ALLOW_BYPASS;
    } else {
      process.env.CLAUDE_PLUGIN_ALLOW_BYPASS = prev;
    }
  }
});

test("buildClaudeArgs strips top-level $schema without mutating input", () => {
  const schemaObj = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      meta: {
        $schema: "keep-nested",
        type: "string",
      },
    },
  };

  const fromObj = buildClaudeArgs({ jsonSchema: schemaObj });
  const objIdx = fromObj.indexOf("--json-schema");
  assert.ok(objIdx >= 0);
  const parsedFromObj = JSON.parse(fromObj[objIdx + 1]);
  assert.equal("$schema" in parsedFromObj, false);
  assert.equal(parsedFromObj.properties.meta.$schema, "keep-nested");
  assert.equal(schemaObj.$schema, "https://json-schema.org/draft/2020-12/schema");

  const fromStr = buildClaudeArgs({ jsonSchema: JSON.stringify(schemaObj) });
  const strIdx = fromStr.indexOf("--json-schema");
  assert.ok(strIdx >= 0);
  const parsedFromStr = JSON.parse(fromStr[strIdx + 1]);
  assert.equal("$schema" in parsedFromStr, false);
  assert.equal(parsedFromStr.properties.meta.$schema, "keep-nested");

  const invalidStr = buildClaudeArgs({ jsonSchema: "not-json" });
  assert.equal(invalidStr[invalidStr.indexOf("--json-schema") + 1], "not-json");
});

test("parseClaudeJsonOutput extracts session_id, structured_output, and fallback JSON", () => {
  const structured = parseClaudeJsonOutput(
    JSON.stringify({
      type: "result",
      is_error: false,
      result: "ok",
      session_id: "sid-123",
      total_cost_usd: 0.0123,
      duration_ms: 1500,
      structured_output: { verdict: "approve", summary: "Clean", findings: [], next_steps: [] },
    }),
  );
  assert.equal(structured.sessionId, "sid-123");
  assert.equal(structured.structuredOutput.verdict, "approve");
  assert.equal(structured.costUsd, 0.0123);

  const embedded = parseClaudeJsonOutput(
    JSON.stringify({
      session_id: "sid-456",
      result: JSON.stringify({ verdict: "needs-attention", summary: "Bug", findings: [], next_steps: [] }),
    }),
  );
  assert.equal(embedded.structuredOutput.verdict, "needs-attention");
});

test("parseClaudeJsonOutput extracts diagnostic fields from error envelopes", () => {
  const parsed = parseClaudeJsonOutput(
    JSON.stringify({
      type: "result",
      is_error: true,
      subtype: "error_max_budget_usd",
      errors: ["Exceeded budget of $0.50", "", null],
      terminal_reason: "budget_exhausted",
      permission_denials: [{ tool_name: "Bash", reason: "denied" }],
      num_turns: 2,
      session_id: "sid-err-1",
    }),
  );

  assert.equal(parsed.isError, true);
  assert.equal(parsed.result, "");
  assert.equal(parsed.subtype, "error_max_budget_usd");
  assert.deepEqual(parsed.errors, ["Exceeded budget of $0.50"]);
  assert.equal(parsed.terminalReason, "budget_exhausted");
  assert.deepEqual(parsed.permissionDenials, [{ tool_name: "Bash", reason: "denied" }]);
  assert.equal(parsed.numTurns, 2);

  const empty = parseClaudeJsonOutput("");
  assert.deepEqual(empty.errors, []);
  assert.equal(empty.subtype, null);
  assert.equal(empty.terminalReason, null);
  assert.deepEqual(empty.permissionDenials, []);
  assert.equal(empty.numTurns, null);

  const plain = parseClaudeJsonOutput("plain error text");
  assert.deepEqual(plain.errors, []);
  assert.equal(plain.subtype, null);
  assert.equal(plain.terminalReason, null);
  assert.deepEqual(plain.permissionDenials, []);
  assert.equal(plain.numTurns, null);
});

function createErrorFakeClaude(dir) {
  const jsPath = path.join(dir, "fake-err-claude.mjs");
  fs.writeFileSync(
    jsPath,
    `#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => {
  if (process.env.FAKE_STDOUT) process.stdout.write(process.env.FAKE_STDOUT);
  if (process.env.FAKE_STDERR) process.stderr.write(process.env.FAKE_STDERR);
  process.exit(Number(process.env.FAKE_EXIT || 1));
});
`,
    "utf8",
  );
  if (process.platform === "win32") {
    const cmdPath = path.join(dir, "fake-err-claude.cmd");
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, "utf8");
    return cmdPath;
  }
  fs.chmodSync(jsPath, 0o755);
  return jsPath;
}

test("runClaude prioritizes error sources and strips leading Error: prefix", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-err-"));
  const fakeBin = createErrorFakeClaude(tmp);
  const prevBin = process.env.CLAUDE_BIN;
  const prevStdout = process.env.FAKE_STDOUT;
  const prevStderr = process.env.FAKE_STDERR;
  const prevExit = process.env.FAKE_EXIT;
  process.env.CLAUDE_BIN = fakeBin;

  const invoke = async (stdout, stderr, exit = "1") => {
    process.env.FAKE_STDOUT = stdout;
    process.env.FAKE_STDERR = stderr;
    process.env.FAKE_EXIT = exit;
    return runClaude({ prompt: "hi", cwd: tmp });
  };

  try {
    const fromErrors = await invoke(
      JSON.stringify({
        is_error: true,
        subtype: "error_max_budget_usd",
        errors: ["Error: budget exceeded", "limit reached"],
        result: "fallback result",
        terminal_reason: "budget_exhausted",
      }),
      "stderr noise",
    );
    assert.equal(fromErrors.ok, false);
    assert.equal(fromErrors.error, "budget exceeded; limit reached");
    assert.equal(fromErrors.subtype, "error_max_budget_usd");
    assert.equal(fromErrors.terminalReason, "budget_exhausted");

    const fromResult = await invoke(
      JSON.stringify({ is_error: true, result: "Error: api down", terminal_reason: "api_error" }),
      "stderr noise",
    );
    assert.equal(fromResult.error, "api down");

    const fromStderr = await invoke(
      JSON.stringify({ is_error: true, terminal_reason: "api_error" }),
      "Error: stderr boom\n",
    );
    assert.equal(fromStderr.error, "stderr boom");

    const fromReason = await invoke(
      JSON.stringify({ is_error: true, terminal_reason: "budget_exhausted" }),
      "",
    );
    assert.equal(fromReason.error, "Claude failed (budget_exhausted)");

    const fromExit = await invoke("", "", "2");
    assert.equal(fromExit.error, "claude exited with code 2");

    const streamLine = JSON.stringify({
      type: "assistant",
      session_id: VALID_UUID,
      message: {
        model: "claude-sonnet-4-5",
        content: [{ type: "text", text: "Partial assistant prose" }],
      },
    });
    process.env.FAKE_STDOUT = `${streamLine}\n`;
    process.env.FAKE_STDERR = "Error: real stderr failure\n";
    process.env.FAKE_EXIT = "1";
    const fromStreamCrash = await runClaude({
      prompt: "hi",
      cwd: tmp,
      outputFormat: "stream-json",
    });
    assert.equal(fromStreamCrash.ok, false);
    assert.equal(fromStreamCrash.hasResultEvent, false);
    assert.equal(fromStreamCrash.error, "real stderr failure");
    assert.equal(fromStreamCrash.partialOutput, "Partial assistant prose");
  } finally {
    if (prevBin === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = prevBin;
    if (prevStdout === undefined) delete process.env.FAKE_STDOUT;
    else process.env.FAKE_STDOUT = prevStdout;
    if (prevStderr === undefined) delete process.env.FAKE_STDERR;
    else process.env.FAKE_STDERR = prevStderr;
    if (prevExit === undefined) delete process.env.FAKE_EXIT;
    else process.env.FAKE_EXIT = prevExit;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("renderJobResult strips duplicated Error: prefix and formats permission denials", () => {
  const renderedFailed = renderJobResult({
    id: "rsc-1",
    kind: "rescue",
    status: "failed",
    error: "Error: budget exceeded",
    permissionDenials: [
      "Bash(rm -rf /)",
      { tool_name: "Bash", reason: "policy blocked" },
      { toolName: "Write", tool_input: { file_path: "a.txt" } },
    ],
  });

  assert.match(renderedFailed, /^Error: budget exceeded$/m);
  assert.doesNotMatch(renderedFailed, /Error:\s*Error:/i);
  assert.match(renderedFailed, /Permission denials:/);
  assert.match(renderedFailed, /- Bash\(rm -rf \/\)/);
  assert.match(renderedFailed, /- Bash: policy blocked/);
  assert.match(renderedFailed, /- Write: \{"file_path":"a\.txt"\}/);

  const renderedCompleted = renderJobResult({
    id: "rsc-2",
    kind: "rescue",
    status: "completed",
    result: "done with partial access",
    permissionDenials: [{ tool_name: "Edit", reason: "readonly" }],
  });

  assert.match(renderedCompleted, /done with partial access/);
  assert.match(renderedCompleted, /Permission denials:/);
  assert.match(renderedCompleted, /- Edit: readonly/);
});

test("runClaude times out, kills child process tree, and resolves timedOut result", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugin-timeout-"));
  const jsPath = path.join(tmp, "fake-sleep-claude.mjs");
  const markerPath = path.join(tmp, "finished.txt");
  fs.writeFileSync(
    jsPath,
    `#!/usr/bin/env node
import fs from "node:fs";
setTimeout(() => {
  fs.writeFileSync(${JSON.stringify(markerPath)}, "late", "utf8");
}, 2000);
`,
    "utf8",
  );
  let fakeBin = jsPath;
  if (process.platform === "win32") {
    const cmdPath = path.join(tmp, "fake-sleep-claude.cmd");
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, "utf8");
    fakeBin = cmdPath;
  } else {
    fs.chmodSync(jsPath, 0o755);
  }

  const prevBin = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = fakeBin;
  const started = Date.now();
  try {
    const res = await runClaude({ prompt: "slow", cwd: tmp, timeoutMs: 250 });
    const elapsed = Date.now() - started;
    assert.equal(res.ok, false);
    assert.equal(res.timedOut, true);
    assert.equal(res.exitCode, null);
    assert.equal(res.isError, true);
    assert.equal(res.result, "");
    assert.equal(res.sessionId, null);
    assert.equal(res.structuredOutput, null);
    assert.equal(res.error, "claude timed out after 250ms");
    assert.ok(elapsed < 1800, `expected fast timeout kill, took ${elapsed}ms`);
    assert.equal(fs.existsSync(markerPath), false);
  } finally {
    if (prevBin === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = prevBin;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("supportsPermissionPromptsFlag gates strictly at >= 2.1.259", () => {
  assert.equal(supportsPermissionPromptsFlag("2.1.258"), false);
  assert.equal(supportsPermissionPromptsFlag("2.1.258 (Claude Code)"), false);
  assert.equal(supportsPermissionPromptsFlag("2.0.999"), false);
  assert.equal(supportsPermissionPromptsFlag("1.9.999"), false);
  assert.equal(supportsPermissionPromptsFlag("2.1.259"), true);
  assert.equal(supportsPermissionPromptsFlag("2.1.259 (Claude Code)"), true);
  assert.equal(supportsPermissionPromptsFlag("v2.1.353"), true);
  assert.equal(supportsPermissionPromptsFlag("2.2.0"), true);
  assert.equal(supportsPermissionPromptsFlag("3.0.0"), true);
  assert.equal(supportsPermissionPromptsFlag(""), false);
  assert.equal(supportsPermissionPromptsFlag(null), false);
  assert.equal(supportsPermissionPromptsFlag("unknown"), false);
});

test("buildClaudeArgs supports stream-json and rescue execution control flags", () => {
  const args = buildClaudeArgs({
    outputFormat: "stream-json",
    sessionId: VALID_UUID,
    sessionName: "agy:rsc-123",
    allowedTools: "Bash(npm test),Read",
    worktree: true,
    forkSession: true,
    permissionPromptsNone: true,
    maxTurns: 5,
  });

  assert.deepEqual(args, [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--allowedTools",
    "Bash(npm test),Read",
    "--session-id",
    VALID_UUID,
    "--name",
    "agy:rsc-123",
    "--worktree",
    "--fork-session",
    "--permission-prompts",
    "none",
    "--max-turns",
    "5",
  ]);

  assert.throws(() => buildClaudeArgs({ outputFormat: "xml" }), /Invalid --output-format/);
  assert.throws(() => buildClaudeArgs({ sessionId: "not-a-uuid" }), /Invalid --session-id/);
  assert.throws(() => buildClaudeArgs({ allowedTools: "Read;rm -rf /" }), /Invalid --allowedTools/);
});

test("createStreamJsonParser handles split NDJSON chunks, progress events, and result diagnostics", () => {
  const updates = [];
  const parser = createStreamJsonParser((u) => updates.push(u));

  const line1 = JSON.stringify({
    type: "system",
    subtype: "init",
    model: "claude-sonnet-4-5",
    session_id: VALID_UUID,
  });
  const line2 = JSON.stringify({
    type: "assistant",
    session_id: VALID_UUID,
    message: {
      model: "claude-sonnet-4-5",
      content: [
        { type: "text", text: "Checking file.mjs" },
        { type: "tool_use", name: "Read", input: { file_path: "file.mjs" } },
      ],
    },
  });
  const line3 = JSON.stringify({
    type: "result",
    is_error: false,
    subtype: "success",
    session_id: VALID_UUID,
    total_cost_usd: 0.025,
    duration_ms: 800,
    num_turns: 3,
    result: "All fixed.",
    permission_denials: [],
  });

  parser.push(line1.slice(0, 15));
  assert.equal(updates.length, 0);
  parser.push(`${line1.slice(15)}\n${line2.slice(0, 20)}`);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].model, "claude-sonnet-4-5");
  assert.equal(updates[0].sessionId, VALID_UUID);

  parser.push(`${line2.slice(20)}\n${line3}`);
  parser.flush();

  assert.equal(updates.length, 2);
  assert.equal(updates[1].partialOutput, "Checking file.mjs");
  assert.equal(updates[1].progress, "Tool: Read");

  const final = parser.getResult();
  assert.equal(final.hasResultEvent, true);
  assert.equal(final.result, "All fixed.");
  assert.equal(final.model, "claude-sonnet-4-5");
  assert.equal(final.costUsd, 0.025);
  assert.equal(final.durationMs, 800);
  assert.equal(final.numTurns, 3);
  assert.equal(final.sessionId, VALID_UUID);
  assert.equal(final.subtype, "success");
  assert.equal(final.partialOutput, "Checking file.mjs");

  const noResultParser = createStreamJsonParser();
  noResultParser.push(
    `${JSON.stringify({
      type: "assistant",
      session_id: VALID_UUID,
      message: { model: "claude-opus-4-1", content: [{ type: "text", text: "Halfway done" }] },
    })}`,
  );
  noResultParser.flush();
  const partialFinal = noResultParser.getResult();
  assert.equal(partialFinal.hasResultEvent, false);
  assert.equal(partialFinal.result, "Halfway done");
  assert.equal(partialFinal.partialOutput, "Halfway done");
  assert.equal(partialFinal.model, "claude-opus-4-1");
  assert.equal(partialFinal.sessionId, VALID_UUID);
});

test("renderStatusList shows live progress, model, and costUsd; renderJobResult shows cancelled partialOutput", () => {
  const status = renderStatusList([
    {
      id: "rsc-123",
      kind: "rescue",
      status: "running",
      createdAt: "2026-12-20T18:00:00.000Z",
      sessionId: VALID_UUID,
      model: "claude-sonnet-4-5",
      costUsd: 0.0123,
      progress: "Tool: Edit",
    },
  ]);
  assert.match(status, /rsc-123/);
  assert.match(status, /running/);
  assert.match(status, /claude-sonnet-4-5/);
  assert.match(status, /\$0\.0123/);
  assert.match(status, /Tool: Edit/);

  const cancelled = renderJobResult({
    id: "rsc-123",
    kind: "rescue",
    status: "cancelled",
    sessionId: VALID_UUID,
    partialOutput: "Started refactoring auth.mjs",
  });
  assert.match(cancelled, /cancelled/i);
  assert.match(cancelled, /Started refactoring auth\.mjs/);
  assert.match(cancelled, new RegExp(`Resume in Claude Code: claude --resume ${VALID_UUID}`));
});
