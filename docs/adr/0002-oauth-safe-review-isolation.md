# Use OAuth-Compatible Review Isolation Instead of `--bare`

**Review** and **Stop Review Gate** runs will isolate Claude Code using OAuth-compatible flags (`--strict-mcp-config`, `--disable-slash-commands`, `--exclude-dynamic-system-prompt-sections`) and explicit tool denials (including `Bash` and write tools) instead of passing `--bare`. Claude Code's `--bare` flag disables OAuth and keychain authentication and only works with `ANTHROPIC_API_KEY` or `apiKeyHelper`, which would break Claude Pro/Max OAuth users installing the public plugin.

## Considered Options

- **Pass `--bare` by default**: Gives stronger isolation from repo hooks and user `CLAUDE.md`, but fails immediately for all OAuth-authenticated users.
- **No isolation flags**: Preserves user preferences, but silently connects repo `.mcp.json` servers on untrusted PRs and inflates per-review token cache costs with personal `CLAUDE.md` instructions.

## Consequences

- Reviews stay read-only (no `Bash` or file writes) and ignore untrusted repo MCP servers while working out of the box for both OAuth and API-key users.
- Because `claude -p` without `--bare` can still load repo-defined Claude hooks in untrusted workspaces, documentation must warn users before reviewing untrusted branches.
