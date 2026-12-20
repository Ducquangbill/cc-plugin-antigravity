---
name: claude
description: >-
  Route `/claude` commands to the Claude Code Companion CLI (setup, review,
  adversarial-review, rescue, status, result, cancel).
---

# `/claude`

Route `/claude <subcommand> [args]` to `../../scripts/claude-companion.mjs` (resolved relative to this `SKILL.md`).

For automatic parallel background **Rescue** offload, prefer the bundled `claude-delegate` subagent. Direct `/claude*` slash commands remain supported.

## Subcommands

- `setup [--enable-review-gate | --disable-review-gate] [--gate-model <model>] [--gate-max-budget-usd <amount>]` — Check `claude` CLI/auth and configure Stop Review Gate (defaults: budget `0.25`, `--max-turns 4`, `120s` timeout, diff-hash dedup, `fullyIdle` + subagent guard, `continuationActive` single-block-per-turn, structured JSON, OAuth-safe read-only isolation with `Bash` denied).
- `review [--base <ref>] [--background | --wait] [--model <m>] [--effort <lvl>] [--max-budget-usd <amt>] [--max-turns <n>]` — OAuth-safe read-only diff review (`plan` mode; `Bash` and edit tools denied).
- `adversarial-review [--base <ref>] [--background | --wait] [--model <m>] [--effort <lvl>] [--max-budget-usd <amt>] [--max-turns <n>] [focus...]` — Steerable OAuth-safe read-only challenge review (`Bash` and edit tools denied).
- `rescue [--resume [<uuid>]] [--fresh] [--readonly] [--permission-mode <mode>] [--allowedTools <tools>] [--worktree] [--fork-session] [--background | --wait] [--model <m>] [--effort <lvl>] [--max-budget-usd <amt>] [--max-turns <n>] <task...>` — Delegate task with pre-assigned session ID, `agy:<jobId>` name, and `stream-json` progress.
- `status` — List active and recent jobs with live `progress`, `model`, and `cost`.
- `result [job-id]` — Show final/partial output, permission denials, and `claude --resume <id>`.
- `cancel [job-id]` — Cancel a running job while preserving partial output and session ID.

Common flags: `--cwd <path>`, `--json`. `bypassPermissions` is blocked unless `CLAUDE_PLUGIN_ALLOW_BYPASS=1`.

## Execution

Run from the user's current workspace directory using the explicit relative path `../../scripts/claude-companion.mjs` from this `SKILL.md`:

- Unix: `node "<skill_dir>/../../scripts/claude-companion.mjs" <subcommand> <args...>`
- Windows PowerShell: `node "<skill_dir>/../../scripts/claude-companion.mjs" <subcommand> <args...>`

Present output verbatim without rewriting findings, file paths, or `claude --resume` session IDs. If invoked with no subcommand, show the list above.
