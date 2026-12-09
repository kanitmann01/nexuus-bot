# AGENTS.md

Nexuus Bot is a personal agent desktop app. Electron shell, React 19 renderer, TypeScript main process as the backend, typed IPC only (no localhost HTTP in the app), SQLite via better-sqlite3 + Drizzle, all data local.

## Stack

TypeScript everywhere. React 19 for the renderer. Tailwind CSS for styling (the initial scaffold uses plain CSS and is migrated to Tailwind in the next renderer ticket). Electron for the shell. Vitest + Testing Library for tests, Playwright `_electron` for end-to-end.

## Dev rules

Follow the development rules vendored in `docs/agents/rules/` (from chendongqi/awesome-ai-coding): `coding-style.md`, `react-frontend.md`, `nodejs.md`, `security.md`, `testing.md`, `git-workflow.md`, `patterns.md`, `performance.md`, `agents.md`. Where a rule conflicts with this file or the ticket, the ticket wins; flag the conflict in the PR.

For exported-function JSDoc, follow `docs/docstrings.md`.

## Agent skills

### Issue tracker

GitHub issues in this repo. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage labels. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `CONTEXT.md` + `docs/adr/`. See `docs/agents/domain.md`.

## Dependencies

- **License rule (enterprise requirement):** new dependencies must be MIT licensed. Before adding any dependency, check its license; do not adopt a non-MIT package without flagging it for owner approval. Dual-licensed packages count if MIT is one of the options. Owner-approved exceptions already in the stack: `drizzle-orm` (Apache-2.0, runtime), `typescript` and `@playwright/test` (Apache-2.0, dev tools). Copyleft licenses (GPL/AGPL/MPL-style) are never allowed.
- **Do not reinvent the wheel:** when a maintained open-source component (or a whole app, or a piece of one) on GitHub solves the need, adopt it instead of writing it by hand - as long as it does not bloat the application. Prefer a small, focused component over a large framework; if adopting something large, justify the size in the PR.
