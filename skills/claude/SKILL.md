---
name: claude
description: >-
  Invoke Claude Code CLI directly from Antigravity. Use when the user runs
  `/claude` or asks to delegate a review, adversarial review, rescue task, or
  check Claude job status/results/cancel/setup.
---

# `/claude` — Claude Code Companion for Antigravity

Route `/claude <subcommand> [args]` to the bundled Node companion script at
`../../scripts/claude-companion.mjs` (resolved relative to this `SKILL.md`).

## Subcommands

- `setup [--enable-review-gate | --disable-review-gate]` — Check `claude` CLI availability, auth, and toggle the optional Stop review gate hook.
- `review [--base <ref>] [--background] [--model <m>] [--effort <lvl>]` — Read-only code review of uncommitted changes or branch diff vs `<ref>`.
- `adversarial-review [--base <ref>] [--background] [focus...]` — Steerable read-only review challenging design, assumptions, and failure modes.
- `rescue [--resume [id]] [--fresh] [--readonly] [--background] [--model <m>] [--effort <lvl>] <task...>` — Delegate debugging, investigation, or implementation to Claude Code.
- `status` — Show active and recent Claude jobs for the current workspace.
- `result [job-id]` — Show final output and `claude --resume <id>` command for a finished job.
- `cancel [job-id]` — Cancel a running background Claude job.

## Execution Steps

1. Resolve `<plugin_root>` as two directories above this `SKILL.md` file.
2. Run in the user's current workspace directory:
   ```bash
   node "<plugin_root>/scripts/claude-companion.mjs" <subcommand> <args...>
   ```
3. Present the output directly to the user without rewriting technical findings, file paths, or `claude --resume` session IDs.
4. If the user ran `/claude` with no subcommand, show the subcommand list above.
