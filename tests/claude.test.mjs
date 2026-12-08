import assert from "node:assert/strict";
import test from "node:test";
import { buildClaudeArgs, parseClaudeJsonOutput } from "../scripts/lib/claude.mjs";

test("buildClaudeArgs constructs valid flags and validates enums", () => {
  const args = buildClaudeArgs({
    model: "sonnet",
    effort: "high",
    permissionMode: "plan",
    disallowedTools: ["Edit", "Write"],
    resume: "sess-abc",
    maxBudgetUsd: "2.5",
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
    "sess-abc",
    "--max-budget-usd",
    "2.5",
  ]);

  assert.throws(() => buildClaudeArgs({ effort: "turbo" }), /Invalid --effort/);
  assert.throws(() => buildClaudeArgs({ permissionMode: "yolo" }), /Invalid --permission-mode/);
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
