import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "../scripts/lib/args.mjs";

const VALID_UUID = "550e8400-e29b-41d4-a716-446655440000";

test("parseArgs handles flags, positional text, and --resume variants", () => {
  const r1 = parseArgs(["adversarial-review", "--base", "main", "--background", "check", "races"]);
  assert.equal(r1.command, "adversarial-review");
  assert.equal(r1.flags.base, "main");
  assert.equal(r1.flags.background, true);
  assert.deepEqual(r1.positional, ["check", "races"]);

  const r2 = parseArgs(["rescue", "--resume", VALID_UUID, "apply", "fix"]);
  assert.equal(r2.flags.resume, VALID_UUID);
  assert.deepEqual(r2.positional, ["apply", "fix"]);

  const r3 = parseArgs(["rescue", "--resume", "--model=sonnet", "continue"]);
  assert.equal(r3.flags.resume, true);
  assert.equal(r3.flags.model, "sonnet");
  assert.deepEqual(r3.positional, ["continue"]);

  const r4 = parseArgs(["rescue", "--resume", "apply", "the", "top", "fix", "from", "the", "last", "run"]);
  assert.equal(r4.flags.resume, true);
  assert.deepEqual(r4.positional, ["apply", "the", "top", "fix", "from", "the", "last", "run"]);

  const r5 = parseArgs(["rescue", "-r", "sess_12345", "apply", "fix"]);
  assert.equal(r5.flags.resume, true);
  assert.deepEqual(r5.positional, ["sess_12345", "apply", "fix"]);

  const r6 = parseArgs(["rescue", `--resume=${VALID_UUID}`, "fix"]);
  assert.equal(r6.flags.resume, VALID_UUID);
  assert.deepEqual(r6.positional, ["fix"]);

  assert.throws(() => parseArgs(["rescue", "--resume=", "fix"]), /--resume/);
});

test("parseArgs validates --resume=, --model, --max-budget-usd, and --max-turns", () => {
  assert.throws(() => parseArgs(["rescue", "--resume=bad", "fix"]), /--resume/);
  assert.throws(() => parseArgs(["rescue", "--resume=sess_12345", "fix"]), /--resume/);

  assert.equal(parseArgs(["review", "--model", "claude-sonnet-4-5:latest"]).flags.model, "claude-sonnet-4-5:latest");
  assert.throws(() => parseArgs(["review", "--model", "sonnet;whoami"]), /--model/);
  assert.throws(() => parseArgs(["review", "--model=sonnet & echo hi"]), /--model/);
  assert.throws(() => parseArgs(["review", "--model", ".bad"]), /--model/);

  assert.equal(parseArgs(["review", "--max-budget-usd", "0.25"]).flags.maxBudgetUsd, "0.25");
  assert.equal(parseArgs(["review", "--max-budget-usd=2"]).flags.maxBudgetUsd, "2");
  assert.throws(() => parseArgs(["review", "--max-budget-usd", "0"]), /--max-budget-usd/);
  assert.throws(() => parseArgs(["review", "--max-budget-usd", "0.0"]), /--max-budget-usd/);
  assert.throws(() => parseArgs(["review", "--max-budget-usd=-1"]), /Invalid --max-budget-usd/);
  assert.throws(() => parseArgs(["review", "--max-budget-usd", "-1"]), /Invalid --max-budget-usd/);
  assert.throws(() => parseArgs(["review", "--max-budget-usd", "-.5"]), /Invalid --max-budget-usd/);
  assert.throws(() => parseArgs(["review", "--max-budget-usd", "abc"]), /--max-budget-usd/);

  assert.equal(parseArgs(["rescue", "--max-turns", "4", "fix"]).flags.maxTurns, "4");
  assert.equal(parseArgs(["rescue", "--max-turns=10", "fix"]).flags.maxTurns, "10");
  assert.throws(() => parseArgs(["rescue", "--max-turns", "0", "fix"]), /--max-turns/);
  assert.throws(() => parseArgs(["rescue", "--max-turns", "-2", "fix"]), /Invalid --max-turns/);
  assert.throws(() => parseArgs(["rescue", "--max-turns=1.5", "fix"]), /--max-turns/);
  assert.throws(() => parseArgs(["rescue", "--max-turns=abc", "fix"]), /--max-turns/);

  const gateSetup = parseArgs(["setup", "--gate-model", "haiku", "--gate-max-budget-usd", "0.5"]);
  assert.equal(gateSetup.flags.gateModel, "haiku");
  assert.equal(gateSetup.flags.gateMaxBudgetUsd, "0.5");
  assert.throws(() => parseArgs(["setup", "--gate-model", "haiku;id"]), /--model/);
  assert.throws(() => parseArgs(["setup", "--gate-max-budget-usd", "0"]), /--max-budget-usd/);
  assert.throws(() => parseArgs(["setup", "--gate-max-budget-usd=-1"]), /Invalid --max-budget-usd/);
  assert.throws(() => parseArgs(["setup", "--gate-max-budget-usd", "-0.5"]), /Invalid --max-budget-usd/);
});

test("parseArgs rejects unknown flags and missing values", () => {
  assert.throws(() => parseArgs(["review", "--unknown"]), /Unknown option/);
  assert.throws(() => parseArgs(["review", "--base"]), /Missing value/);
  assert.throws(() => parseArgs(["review", "--base", "--json"]), /Missing value for --base/);
  assert.throws(() => parseArgs(["review", "--base", "-1"]), /Missing value for --base/);
});

test("parseArgs handles --allowedTools, --worktree, and --fork-session and rejects --allowed-tools", () => {
  const r1 = parseArgs([
    "rescue",
    "--allowedTools",
    "Bash(npm test),Read,Edit",
    "--worktree",
    "--fork-session",
    "fix",
  ]);
  assert.equal(r1.flags.allowedTools, "Bash(npm test),Read,Edit");
  assert.equal(r1.flags.worktree, true);
  assert.equal(r1.flags.forkSession, true);
  assert.deepEqual(r1.positional, ["fix"]);

  assert.throws(() => parseArgs(["rescue", "--allowed-tools=Read,Grep", "inspect"]), /Unknown option/);

  assert.throws(() => parseArgs(["rescue", "--allowedTools=", "fix"]), /--allowedTools/);
  assert.throws(() => parseArgs(["rescue", "--allowedTools", "   ", "fix"]), /--allowedTools/);
  for (const bad of ["Read;id", "Read|cat", "Read&whoami", "Read<a", "Read>b", "Read`id`", "Read$(id)", "Read\nEdit", "Read\rEdit"]) {
    assert.throws(() => parseArgs(["rescue", "--allowedTools", bad, "fix"]), /--allowedTools/);
  }
});
