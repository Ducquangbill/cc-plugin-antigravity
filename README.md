# cc-plugin-antigravity

An Antigravity plugin that invokes **Claude Code (`claude`)** directly from Antigravity for read-only code reviews, adversarial reviews, Stop Review Gate checks, and parallel background task delegation — inspired by [`openai/codex-plugin-cc`](https://github.com/openai/codex-plugin-cc).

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

Verify plugin structure and Antigravity compatibility:

```bash
npm run validate
```

Or validate directly with `agy`:

```bash
agy plugin validate https://github.com/Ducquangbill/cc-plugin-antigravity --strict
```

## Usage in Antigravity

Invoke via `/claude <subcommand>` or the dedicated `/claude-*` skills:

```text
/claude setup
/claude setup --enable-review-gate --gate-model sonnet --gate-max-budget-usd 0.25
/claude review
/claude review --base main --background
/claude adversarial-review --base main check for race conditions and auth flaws
/claude rescue investigate why the integration tests fail
/claude rescue --resume apply the top fix from the last run
/claude rescue --resume 550e8400-e29b-41d4-a716-446655440000 continue the refactor
/claude rescue --background --worktree --allowedTools "Bash,Read,Edit,Write" --max-turns 8 add unit tests
/claude rescue --model opus --effort high --readonly audit error handling
/claude status
/claude result
/claude cancel
```

## Commands

| Command | Description |
| :--- | :--- |
| `/claude setup` | Verify `claude` binary/auth and configure Stop Review Gate (`--enable-review-gate`, `--disable-review-gate`, `--gate-model <model>`, `--gate-max-budget-usd <amount>`) |
| `/claude review` | OAuth-safe read-only code review of uncommitted changes or `--base <ref>` (`plan` mode; `Bash` and edit tools denied; no custom focus text) |
| `/claude adversarial-review` | Steerable OAuth-safe read-only review challenging design, assumptions, and failure modes |
| `/claude rescue` | Delegate investigation or edits (`--resume [<uuid>]`, `--fresh`, `--readonly`, `--permission-mode <mode>`, `--allowedTools <tools>`, `--worktree`, `--fork-session`, `--max-turns <n>`, `--max-budget-usd <amount>`) |
| `/claude status` | List active and recent jobs with live `progress`, `model`, and `cost` |
| `/claude result [id]` | Show final or partial output, permission denials, metadata, and `claude --resume <session-id>` command |
| `/claude cancel [id]` | Cancel a running background job while preserving partial output and its pre-assigned session ID |

Common flags: `--model <model>`, `--effort <low|medium|high|xhigh|max>`, `--max-budget-usd <amount>`, `--max-turns <n>`, `--background`, `--wait`, `--cwd <path>`, `--json`.

Note: `--resume` accepts an optional UUID session ID. Non-UUID words after `--resume` are treated as task text and resume the latest **Rescue** **Claude Session**.

## Environment Variables

| Variable | Purpose |
| :--- | :--- |
| `CLAUDE_PLUGIN_ALLOW_BYPASS=1` | Explicitly unlock `--permission-mode bypassPermissions` (blocked by default) |
| `CLAUDE_PLUGIN_STATE_DIR` | Override the workspace state directory |
| `CLAUDE_CONTRACT_TEST=1` | Enable the opt-in live contract test against the real installed `claude` CLI |

## Delegation & Stop Review Gate

1. **`claude-delegate` Subagent (`agents/claude-delegate.md` + `rules/AGENTS.md`)**: Antigravity stays the default for planning, heavy execution, and review. For automatic parallel (`--background`), well-scoped, independent **Rescue** subtasks (boilerplate, unit tests from an existing pattern, docs, repetitive multi-file edits), `rules/AGENTS.md` prefers dispatching the bundled `claude-delegate` subagent (`subagent: true`, `mainAgent: false`, `model: flash_lite`). Direct `/claude*` slash commands remain available for user-initiated invocations.
2. **Stop Review Gate (`hooks.json`, disabled by default)**: Optional `Stop` hook for cross-model review of uncommitted Git changes before Antigravity finishes a turn:
   ```text
   /claude setup --enable-review-gate
   /claude setup --disable-review-gate
   /claude setup --gate-model sonnet --gate-max-budget-usd 0.25
   ```
   Guardrails:
   - Single-block-per-turn via `continuationActive` (prevents stop loops)
   - Diff-hash deduplication skips unchanged working trees
   - `fullyIdle` and top-level conversation guards skip runs while background work or subagents are active
   - Caps each review at `--max-turns 4`, `120s` internal timeout, and `--max-budget-usd` (default `0.25`), overridable via `--gate-model` and `--gate-max-budget-usd`
   - Uses `--no-session-persistence`, structured JSON output (`schemas/stop-review-gate.schema.json`), and fail-open behavior on errors or timeouts

## Streaming, Cancellation & State

- **Live progress**: **Rescue** runs pre-assign a UUID `--session-id` with `--name agy:<jobId>` and stream `--output-format stream-json` events so `/claude status` shows live `progress`, `model`, and `cost`.
- **Resumable cancel**: `/claude cancel` stops the worker while preserving partial output and the pre-assigned session ID for `/claude result` or `/claude rescue --resume <uuid>`.
- **Permission prompts**: On Claude Code `>=2.1.259`, **Rescue** passes `--permission-prompts none` automatically.
- **Persistent workspace state**: Stored in the OS user-data directory (`%LOCALAPPDATA%\cc-plugin-antigravity` on Windows, `$XDG_DATA_HOME/cc-plugin-antigravity` or `~/.local/share/cc-plugin-antigravity` on Unix), keyed by canonical Git root (override with `CLAUDE_PLUGIN_STATE_DIR`).
- **Retention & privacy**: Retains at most 50 newest job records per workspace and never persists raw diffs or task prompts in job JSON files (background prompts pass through an ephemeral handoff file deleted on pickup or cancel).

## Security & Untrusted Repositories

- **OAuth-safe isolation (ADR-0002)**: **Review** and **Stop Review Gate** pass `--strict-mcp-config`, `--disable-slash-commands`, and `--exclude-dynamic-system-prompt-sections` with `--permission-mode plan` and `Bash`/`Edit`/`Write`/`NotebookEdit` denied. The plugin intentionally does **not** pass `--bare` by default because `--bare` disables OAuth/keychain authentication and breaks Claude Pro/Max users.
- **Repo hooks caveat**: Because `claude -p` without `--bare` can still load repository-defined Claude hooks in untrusted workspaces, inspect untrusted branches or disable hooks before running reviews on untrusted PRs.
- **Bypass protection**: `--permission-mode bypassPermissions` is refused unless `CLAUDE_PLUGIN_ALLOW_BYPASS=1` is set explicitly.

## Development & Validation

```bash
npm test
npm run validate:structure
npm run validate
```

To run the opt-in live contract test against the real `claude` CLI:

```bash
CLAUDE_CONTRACT_TEST=1 npm test
```

`npm run validate` runs both `scripts/validate-plugin.mjs` and `agy plugin validate --json .`, ignoring only the expected contributor-only root `AGENTS.md` warning while failing on any error or other warning.
