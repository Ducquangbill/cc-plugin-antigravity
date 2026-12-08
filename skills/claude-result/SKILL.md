---
name: claude-result
description: >-
  Show the stored output and `claude --resume` session ID for a finished Claude
  Code job. Use for `/claude-result` or `/claude result`.
---

# `/claude-result`

Run:

```bash
node "<plugin_root>/scripts/claude-companion.mjs" result [job-id]
```

where `<plugin_root>` is two directories above this `SKILL.md`. Present the stored output verbatim.
