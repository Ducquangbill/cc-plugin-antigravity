---
name: claude-rescue
description: >-
  Delegate parallel (`--background`) mechanical subtasks (boilerplate, unit
  tests, docs, repetitive edits) or user-requested tasks to Claude Code CLI.
  Use for `/claude-rescue` or `/claude rescue`. Supports `--resume`, `--fresh`,
  `--readonly`, `--background`, `--model`, and `--effort`.
---

# `/claude-rescue`

Delegate a task to Claude Code from Antigravity.

## Selection Guidance

- Default to Antigravity for all work.
- Use `claude-rescue` only when the user asks for `/claude`, or to offload **parallel** (`--background`), well-specified, independent mechanical subtasks.
- Do not invoke for sequential tasks, small inline edits, or ambiguous/high-complexity work.

## Execution

1. Resolve `<plugin_root>` as two directories above this `SKILL.md`.
2. Execute in the current workspace:
   ```bash
   node "<plugin_root>/scripts/claude-companion.mjs" rescue [flags] <task...>
   ```
   Supported flags:
   - `--resume [session-id]`: continue the specified or most recent rescue session
   - `--fresh`: force a new Claude session
   - `--readonly`: run in `plan` mode with file edits disabled
   - `--permission-mode <mode>`: override permission mode (default: `acceptEdits`)
   - `--background` / `--wait`: run detached or wait for completion
   - `--model <model>`, `--effort <level>`, `--max-budget-usd <amount>`
3. Report Claude's result and `claude --resume <session-id>` verbatim.
