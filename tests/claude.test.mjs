import assert from "node:assert/strict";
import test from "node:test";
import { buildClaudeArgs, parseClaudeJsonOutput } from "../scripts/lib/claude.mjs";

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
