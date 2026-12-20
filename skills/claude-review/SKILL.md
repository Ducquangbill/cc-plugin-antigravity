---
name: claude-review
description: >-
  Read-only Claude Code diff review against uncommitted changes or `--base <ref>`
  (`/claude-review`).
---

# `/claude-review`

Run an OAuth-safe read-only diff review (`--permission-mode plan`, `Bash`/`Edit`/`Write`/`NotebookEdit` denied, `--strict-mcp-config`, `--disable-slash-commands`, `--exclude-dynamic-system-prompt-sections`). Does not accept custom focus text; use `/claude-adversarial-review` to steer focus.

Run `../../scripts/claude-companion.mjs` relative to this `SKILL.md` from the workspace directory (forward slashes work in both Unix shells and Windows PowerShell):

```text
Unix:               node "<skill_dir>/../../scripts/claude-companion.mjs" review [flags]
Windows PowerShell: node "<skill_dir>/../../scripts/claude-companion.mjs" review [flags]
```

Flags: `--base <ref>`, `--background`, `--wait`, `--model <model>`, `--effort <low|medium|high|xhigh|max>`, `--max-budget-usd <amount>`, `--max-turns <n>`, `--cwd <path>`, `--json`.

Return the verdict, findings, and `claude --resume <session-id>` verbatim.
