---
name: claude-setup
description: >-
  Check whether the local Claude Code CLI (`claude`) is installed and
  authenticated, and enable or disable the optional Stop Review Gate hook
  (`--enable-review-gate`, `--disable-review-gate`). Use for `/claude-setup` or
  `/claude setup`.
---

# `/claude-setup`

Run the bundled companion script from two directories above this `SKILL.md`:

```bash
node "<plugin_root>/scripts/claude-companion.mjs" setup [--enable-review-gate | --disable-review-gate]
```

Report CLI version, auth status, and Stop review gate state. If not logged in, tell the user to run `claude auth login`.
