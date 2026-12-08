# cc-plugin-antigravity

An Antigravity plugin that invokes **Claude Code (`claude`)** directly from Antigravity for code reviews, adversarial reviews, and task delegation — inspired by [`openai/codex-plugin-cc`](https://github.com/openai/codex-plugin-cc).

## Requirements

- [Claude Code CLI](https://code.claude.com) (`claude`) installed and authenticated (`claude auth login` or `ANTHROPIC_API_KEY`)
- Node.js 18.18+
- Antigravity CLI (`agy`) / IDE / App

## Install

Install directly from GitHub:

```bash
agy plugin install https://github.com/Ducquangbill/cc-plugin-antigravity
```

Or from a local clone:

```bash
agy plugin install ./cc-plugin-antigravity
```

Verify installation:

```bash
agy plugin validate https://github.com/Ducquangbill/cc-plugin-antigravity --strict
```

## Usage in Antigravity

Invoke via `/claude <subcommand>` or the dedicated `/claude-*` skills:

```text
/claude setup
/claude review
/claude review --base main --background
/claude adversarial-review --base main check for race conditions and auth flaws
/claude rescue investigate why the integration tests fail
/claude rescue --resume apply the top fix from the last run
/claude rescue --model opus --effort high --readonly audit error handling
/claude status
/claude result
/claude cancel
```

## Commands

| Command | Description |
| :--- | :--- |
| `/claude setup` | Verify `claude` binary, auth, and toggle `--enable-review-gate` / `--disable-review-gate` |
| `/claude review` | Read-only code review of uncommitted changes or `--base <ref>` |
| `/claude adversarial-review` | Steerable read-only review challenging design, assumptions, and failure modes |
| `/claude rescue` | Delegate investigation or fixes to Claude Code (`--resume`, `--fresh`, `--readonly`) |
| `/claude status` | List active and recent jobs for the current workspace |
| `/claude result [id]` | Show stored output and `claude --resume <session-id>` command |
| `/claude cancel [id]` | Cancel a running background job |

## Auto-Invoke Mechanisms

1. **Controlled Light-Executor Delegation (`rules/AGENTS.md` + `skills/claude-rescue`)**: Antigravity handles planning, heavy execution, and review by default. It only delegates to `claude-rescue` when explicitly requested or to offload well-scoped, repetitive/parallel Light-Executor subtasks (`--background`) to save Antigravity quota — never for small inline edits.
2. **Stop Review Gate (`hooks.json`, disabled by default)**: Optional `Stop` hook for cross-model review when you want Claude Code to gate uncommitted git changes before Antigravity finishes a turn:
   ```text
   /claude setup --enable-review-gate
   /claude setup --disable-review-gate
   ```
   Guarded by `continuationActive` to prevent infinite loops.

## Testing

```bash
npm test
```
