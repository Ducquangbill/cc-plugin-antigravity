---
name: claude-adversarial-review
description: >-
  Run a steerable read-only adversarial review with Claude Code that challenges
  design choices, assumptions, tradeoffs, and failure modes. Use for
  `/claude-adversarial-review` or `/claude adversarial-review`.
---

# `/claude-adversarial-review`

Run a steerable challenge review via Claude Code (read-only).

1. Resolve `<plugin_root>` as two directories above this `SKILL.md`.
2. Execute in the current workspace:
   ```bash
   node "<plugin_root>/scripts/claude-companion.mjs" adversarial-review [flags] [focus text...]
   ```
   Supported flags: `--base <ref>`, `--background`, `--wait`, `--model <model>`, `--effort <low|medium|high|xhigh|max>`, `--max-budget-usd <amount>`.
3. Return the verdict, findings, and `claude --resume <session-id>` verbatim.
