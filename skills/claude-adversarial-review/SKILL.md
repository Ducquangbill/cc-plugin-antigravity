---
name: claude-adversarial-review
description: >-
  Steerable read-only Claude Code review challenging design, assumptions, and
  failure modes (`/claude-adversarial-review`).
---

# `/claude-adversarial-review`

Run an OAuth-safe read-only challenge review (`--permission-mode plan`, `Bash`/`Edit`/`Write`/`NotebookEdit` denied, `--strict-mcp-config`, `--disable-slash-commands`, `--exclude-dynamic-system-prompt-sections`).

Run `../../scripts/claude-companion.mjs` relative to this `SKILL.md` from the workspace directory (forward slashes work in both Unix shells and Windows PowerShell):

```text
Unix:               node "<skill_dir>/../../scripts/claude-companion.mjs" adversarial-review [flags] [focus text...]
Windows PowerShell: node "<skill_dir>/../../scripts/claude-companion.mjs" adversarial-review [flags] [focus text...]
```

Flags: `--base <ref>`, `--background`, `--wait`, `--model <model>`, `--effort <low|medium|high|xhigh|max>`, `--max-budget-usd <amount>`, `--max-turns <n>`, `--cwd <path>`, `--json`.

Return the verdict, findings, and `claude --resume <session-id>` verbatim.
