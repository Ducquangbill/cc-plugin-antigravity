---
name: claude-review
description: >-
  Run a read-only Claude Code review on uncommitted changes or a branch diff
  against `--base <ref>`. Use for `/claude-review` or `/claude review`.
---

# `/claude-review`

Run a read-only code review via Claude Code (`--permission-mode plan`, edit tools disabled).

1. Resolve `<plugin_root>` as two directories above this `SKILL.md`.
2. Execute in the current workspace:
   ```bash
   node "<plugin_root>/scripts/claude-companion.mjs" review [flags]
   ```
   Supported flags: `--base <ref>`, `--background`, `--wait`, `--model <model>`, `--effort <low|medium|high|xhigh|max>`, `--max-budget-usd <amount>`.
3. Return the verdict, findings, and `claude --resume <session-id>` verbatim.
