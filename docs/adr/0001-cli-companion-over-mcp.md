# Keep CLI Companion Architecture Instead of an MCP Server

We will keep the local Node **Companion** invoked via skills and hooks rather than rewriting the plugin as a stdio MCP server. This keeps zero runtime dependencies, preserves simple cross-platform distribution on GitHub, and avoids maintaining an MCP protocol layer.

## Considered Options

- **Stdio MCP server (`mcp_config.json`)**: Would provide typed tools and automatic access to Antigravity's `${PLUGIN_DATA}` directory, at the cost of adding MCP SDK dependencies, server lifecycle management, and a larger breaking surface once published.

## Consequences

- Because Antigravity does not guarantee exporting `PLUGIN_DATA` to shell commands run by skills, the **Companion** and **Stop Review Gate** share a persistent OS-standard user data directory (`%LOCALAPPDATA%` on Windows, `$XDG_DATA_HOME` / `~/.local/share` on Unix) keyed by canonical Git root, with `CLAUDE_PLUGIN_STATE_DIR` as an override.
