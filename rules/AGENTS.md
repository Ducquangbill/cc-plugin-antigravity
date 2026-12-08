# Claude Code Delegation Policy

Default to Antigravity for all work.

Only invoke `claude-rescue` when:
- The user explicitly asks to use `/claude` or Claude Code.
- Offloading **parallel** (`--background`), well-scoped, mechanical, independent subtasks (e.g., boilerplate, unit tests from an existing pattern, docs, repetitive multi-file edits) to run concurrently or conserve Antigravity quota.

Do NOT auto-invoke `claude-rescue` for sequential tasks, small edits, routine questions, ambiguous tasks, or complex debugging.