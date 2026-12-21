# Coding Standards

Judgement-call standards enforced during `/code-review` (mechanical checks live in `scripts/validate-plugin.mjs`).

## CLI & Process Boundaries

- Reject unsupported CLI flags explicitly per command (including when an env allowlist like `CLAUDE_PLUGIN_ALLOW_BYPASS=1` is set) rather than silently ignoring them.
- Keep single-writer ownership on persisted **Job** JSON: the parent writes `<jobId>.pid` and the ephemeral handoff file before spawning; the worker exclusively mutates `<jobId>.json`.
- On `stream-json` failures without a `type: "result"` event, never mask `stderr` with partial assistant prose; preserve `partialOutput` separately.

## Tests & Domain Language

- Keep subprocess timeout tests timing-insensitive on Windows: use a generous child sleep and wide wall-clock bound under parallel `node --test`, and assert termination via marker absence.
- Use `GLOSSARY.md` terms (**Companion**, **Job**, **Claude Session**, **Review**, **Rescue**, **Stop Review Gate**) and respect ADRs under `docs/adr/`.
- Zero runtime dependencies (Node.js `>=18.18` built-ins only) and ESM `.mjs`.
