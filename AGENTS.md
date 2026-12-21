## Agent skills

### Issue tracker

GitHub Issues on `Ducquangbill/cc-plugin-antigravity` via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at repo root). See `docs/agents/domain.md`.

### Code review

Judgement-call coding standards live in `CODING_STANDARDS.md`.

### Verification

- `npm test` (unit + fake-Claude E2E suite)
- `npm run validate` (structure validator + `agy plugin validate --json`)
- `CLAUDE_CONTRACT_TEST=1 npm test` (opt-in live `claude` CLI contract test)
