---
name: claude-status
description: >-
  List workspace Claude Code jobs with live progress, model, and cost
  (`/claude-status`).
---

# `/claude-status`

Run `../../scripts/claude-companion.mjs` relative to this `SKILL.md` from the workspace directory (forward slashes work in both Unix shells and Windows PowerShell):

```text
Unix:               node "<skill_dir>/../../scripts/claude-companion.mjs" status [flags]
Windows PowerShell: node "<skill_dir>/../../scripts/claude-companion.mjs" status [flags]
```

Flags: `--cwd <path>`, `--json`.

Shows job ID, kind, status, timestamp, session ID prefix, plus live `model`, `cost`, and `progress` lines from active/recent runs. Present the output directly.
