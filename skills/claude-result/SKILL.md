---
name: claude-result
description: >-
  Show output, metadata, and `claude --resume` ID for a Claude Code job
  (`/claude-result`).
---

# `/claude-result`

Run `../../scripts/claude-companion.mjs` relative to this `SKILL.md` from the workspace directory (forward slashes work in both Unix shells and Windows PowerShell):

```text
Unix:               node "<skill_dir>/../../scripts/claude-companion.mjs" result [job-id] [flags]
Windows PowerShell: node "<skill_dir>/../../scripts/claude-companion.mjs" result [job-id] [flags]
```

Flags: `--cwd <path>`, `--json`.

Shows final output (or partial output for running/cancelled jobs), permission denials, model, duration, cost, and `claude --resume <session-id>`. Present output verbatim.
