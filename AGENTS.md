# AGENTS.md

Nexuus Bot is a personal agent desktop app. Electron shell, React 19 renderer, TypeScript main process as the backend, typed IPC only (no localhost HTTP in the app), SQLite via better-sqlite3 + Drizzle, all data local.

## Stack

TypeScript everywhere. React 19 for the renderer. Tailwind CSS for styling (the initial scaffold uses plain CSS and is migrated to Tailwind in the next renderer ticket). Electron for the shell. Vitest + Testing Library for tests, Playwright `_electron` for end-to-end.

## Dev rules

Follow the development rules vendored in `docs/agents/rules/` (from chendongqi/awesome-ai-coding): `coding-style.md`, `react-frontend.md`, `nodejs.md`, `security.md`, `release.md`, `testing.md`, `git-workflow.md`, `patterns.md`, `performance.md`, `agents.md`. Where a rule conflicts with this file or the ticket, the ticket wins; flag the conflict in the PR.

For exported-function JSDoc, follow `docs/docstrings.md`.

## Agent skills

### Issue tracker

GitHub issues in this repo. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage labels. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `CONTEXT.md` + `docs/adr/`. See `docs/agents/domain.md`.

### Design standards

`docs/design-language.md` is the design master; `src/renderer/src/index.css` holds its tokens. It carries the ten principles with their tiers (Floor never waived, Reflex waivable with a reason in `docs/engagement/decisions.md`, Finish judged in review), the master-plus-overrides rule, and the ranked findings table a design review uses.

## Dependencies

- **License rule (enterprise requirement):** new dependencies must be MIT licensed; check each licence and obtain owner approval for non-MIT dependencies, with dual-licensed packages counting if MIT is an option. Record approved exceptions in `licensing-exceptions.json`; GPL, LGPL, AGPL, SSPL and Commons Clause are prohibited, and MPL-style copyleft is forbidden except where explicitly approved as build-only.
- **Do not reinvent the wheel:** when a maintained open-source component (or a whole app, or a piece of one) on GitHub solves the need, adopt it instead of writing it by hand - as long as it does not bloat the application. Prefer a small, focused component over a large framework; if adopting something large, justify the size in the PR.
