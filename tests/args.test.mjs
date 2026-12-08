import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "../scripts/lib/args.mjs";

test("parseArgs handles flags, positional text, and --resume variants", () => {
  const r1 = parseArgs(["adversarial-review", "--base", "main", "--background", "check", "races"]);
  assert.equal(r1.command, "adversarial-review");
  assert.equal(r1.flags.base, "main");
  assert.equal(r1.flags.background, true);
  assert.deepEqual(r1.positional, ["check", "races"]);

  const r2 = parseArgs(["rescue", "--resume", "sess_12345", "apply", "fix"]);
  assert.equal(r2.flags.resume, "sess_12345");
  assert.deepEqual(r2.positional, ["apply", "fix"]);

  const r3 = parseArgs(["rescue", "--resume", "--model=sonnet", "continue"]);
  assert.equal(r3.flags.resume, true);
  assert.equal(r3.flags.model, "sonnet");
  assert.deepEqual(r3.positional, ["continue"]);
});

test("parseArgs rejects unknown flags and missing values", () => {
  assert.throws(() => parseArgs(["review", "--unknown"]), /Unknown option/);
  assert.throws(() => parseArgs(["review", "--base"]), /Missing value/);
});
