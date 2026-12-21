---
name: claude-setup
description: >-
  Check `claude` CLI/auth and configure the optional Stop Review Gate
  (`/claude-setup`).
---

# `/claude-setup`

Run `../../scripts/claude-companion.mjs` relative to this `SKILL.md` from the workspace directory (forward slashes work in both Unix shells and Windows PowerShell):

```text
Unix:               node "<skill_dir>/../../scripts/claude-companion.mjs" setup [flags]
Windows PowerShell: node "<skill_dir>/../../scripts/claude-companion.mjs" setup [flags]
```

## Flags

- `--enable-review-gate` / `--disable-review-gate`: toggle the Stop Review Gate hook
- `--gate-model <model>`: model override for Stop Review Gate checks
- `--gate-max-budget-usd <amount>`: spend cap per gate check (default: `0.25`)
- `--cwd <path>`, `--json`

## Stop Review Gate Guardrails

- Runs with `--max-turns 4`, `120s` timeout, and structured JSON output.
- Diff-hash deduplication skips unchanged working trees.
- `fullyIdle` + subagent guard skips checks while background work or subagents are active.
- `continuationActive` allows at most one block per turn to prevent stop loops.
- Uses OAuth-safe read-only isolation (`plan` mode, `Bash` and edit tools denied).

Report CLI version, auth status, and Stop Review Gate settings. If unauthenticated, tell the user to run `claude auth login`.
