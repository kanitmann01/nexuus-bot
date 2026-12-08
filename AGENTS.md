# AGENTS.md

Nexuus Bot is a personal agent desktop app. Electron shell, React 19 renderer, TypeScript main process as the backend, typed IPC only (no localhost HTTP in the app), SQLite via better-sqlite3 + Drizzle, all data local.

## Agent skills

### Issue tracker

GitHub issues in this repo. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage labels. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `CONTEXT.md` + `docs/adr/`. See `docs/agents/domain.md`.
