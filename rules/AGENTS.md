# Claude Code Delegation Policy

Default to Antigravity for all work.

When automatically offloading **parallel** (`--background`), well-scoped, mechanical, independent **Rescue** subtasks (boilerplate, unit tests from an existing pattern, docs, repetitive multi-file edits), prefer dispatching the bundled `claude-delegate` subagent (`subagent: true`, `model: flash_lite`).

Direct user invocation of all eight `/claude*` slash commands remains available: `/claude`, `/claude-setup`, `/claude-review`, `/claude-adversarial-review`, `/claude-rescue`, `/claude-status`, `/claude-result`, and `/claude-cancel`.

Only offload automatically when tasks are parallel and independent. Do not auto-invoke `claude-delegate` or `claude-rescue` for sequential tasks, small edits, routine questions, ambiguous tasks, or complex debugging.
