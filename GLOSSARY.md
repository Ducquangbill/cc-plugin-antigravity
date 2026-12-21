# CC Plugin for Antigravity

Antigravity plugin bridging Antigravity sessions with Claude Code for code review, task delegation, and automated turn-end checks.

## Language

**Companion**:
The local bridge invoked by Antigravity skills and hooks to run and track Claude Code executions.
_Avoid_: Wrapper, runner, dispatcher

**Job**:
A tracked execution initiated by the **Companion** for a workspace, with its own identifier and lifecycle separate from any underlying **Claude Session**.
_Avoid_: Run, task run, session

**Claude Session**:
Claude Code's own resumable conversation state created for a **Job**.
_Avoid_: Job, thread

**Review**:
A read-only evaluation of workspace changes performed by Claude Code in either standard or adversarial mode.
_Avoid_: Audit, lint, check

**Rescue**:
A delegated coding task handed off to Claude Code with workspace edit access, run either synchronously or in the background.
_Avoid_: Delegation job, handoff, offload task

**Stop Review Gate**:
An optional automated check triggered when a top-level Antigravity turn finishes with unreviewed workspace changes.
_Avoid_: Review hook, auto-review, stop hook
