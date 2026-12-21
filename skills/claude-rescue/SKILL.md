---
name: claude-rescue
description: >-
  Delegate scoped Claude Code tasks (`/claude-rescue`, `--background`,
  `--worktree`, `--resume`).
---

# `/claude-rescue`

Delegate investigation or implementation to Claude Code from Antigravity.

## Selection Guidance

- Default to Antigravity for all work.
- For automatic parallel background offload, prefer the bundled `claude-delegate` subagent.
- Do not auto-invoke for sequential tasks, small inline edits, or ambiguous/high-complexity work.

## Execution

Run `../../scripts/claude-companion.mjs` relative to this `SKILL.md` from the workspace directory (forward slashes work in both Unix shells and Windows PowerShell):

```text
Unix:               node "<skill_dir>/../../scripts/claude-companion.mjs" rescue [flags] <task...>
Windows PowerShell: node "<skill_dir>/../../scripts/claude-companion.mjs" rescue [flags] <task...>
```

Flags:
- `--resume [<uuid>]`: resume the given UUID session or latest rescue session (non-UUID tokens remain part of `<task...>`)
- `--fresh`: start a new Claude session
- `--readonly`: run in `plan` mode with edit tools disabled
- `--permission-mode <mode>`: `plan`, `acceptEdits` (default), `auto`, `dontAsk`, `manual` (`bypassPermissions` requires `CLAUDE_PLUGIN_ALLOW_BYPASS=1`)
- `--allowedTools <tools>`: comma-separated tool allowlist (e.g., permit test commands)
- `--worktree`: isolate edits in a Git worktree
- `--fork-session`: fork when resuming a session
- `--max-turns <n>`, `--max-budget-usd <amount>`
- `--background` / `--wait`: run detached or wait for completion
- `--model <model>`, `--effort <level>`, `--cwd <path>`, `--json`

Rescue pre-assigns a UUID session ID and `--name agy:<jobId>`, streams live progress/model/cost (`stream-json`) to `/claude-status`, and passes `--permission-prompts none` on Claude Code `>=2.1.259`.

Report Claude's result and `claude --resume <session-id>` verbatim.
