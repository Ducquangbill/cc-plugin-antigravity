---
name: claude-cancel
description: >-
  Cancel a running background Claude Code job while keeping partial output and
  session ID (`/claude-cancel`).
---

# `/claude-cancel`

Run `../../scripts/claude-companion.mjs` relative to this `SKILL.md` from the workspace directory (forward slashes work in both Unix shells and Windows PowerShell):

```text
Unix:               node "<skill_dir>/../../scripts/claude-companion.mjs" cancel [job-id] [flags]
Windows PowerShell: node "<skill_dir>/../../scripts/claude-companion.mjs" cancel [job-id] [flags]
```

Flags: `--cwd <path>`, `--json`.

Defaults to the latest running job if `[job-id]` is omitted. Preserves partial output and the pre-assigned session ID so the job can be inspected with `/claude-result` or resumed via `/claude-rescue --resume <id>` / `claude --resume <id>`.
