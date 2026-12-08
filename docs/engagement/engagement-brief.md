# Engagement brief

**Customer / owner:** Kanit Mann (single owner; no other stakeholders).
**Goal:** Port Nexuus Bot (personal desktop agent) from Python to TypeScript Electron and ship `0.2.0-alpha.1`. Source of truth: `docs/alpha-transition-plan.md`, `docs/alpha-transition-grill-log.md`, GitHub issue #1 (spec).
**Work queue:** GitHub issues (`gh`), label `ready-for-agent`, dependencies via "Blocked by" in each body. Conventions: `docs/agents/issue-tracker.md`, `docs/agents/triage-labels.md`.
**Success criteria:** the eight-statement North Star path (plan §7), recorded on Windows/macOS/Linux on a fresh data folder. A slice is done when its Python counterpart is deleted. Data semantics: parity via the differential harness (`harness/`); UI/agent surfaces: judged by the North Star path.

## Constraints
- Stack: Electron + React 19 + TS main process + typed IPC only (no localhost HTTP) + better-sqlite3 + Drizzle + Zod + Biome + Vitest + Playwright `_electron`. See `AGENTS.md`.
- New dependencies must be MIT (dual-licensed OK if MIT is an option). Apache-2.0 exceptions: drizzle-orm, typescript, @playwright/test. Never GPL/AGPL/MPL. Prefer a small maintained OSS component over hand-rolling.
- Dev rules: `docs/agents/rules/*` (TDD, 80%+ coverage, conventional commits, review after code). Ticket wins on conflict; flag it in the PR.
- Renderer never touches ipcRenderer; zod-validate every IPC channel; `{ok,data|error}` envelopes; sandbox on.
- Data stays local; only the configured model endpoint is called.
- Unsigned builds; version `0.2.0-alpha.1`, `alpha` channel; v0.1.2 stays stable latest.
- Never put secrets in briefs, prompts, commits or these files.
- Delivery: branch `ticket/<n>-<slug>` in a separate git worktree, PR with `Closes #n`. Agents never merge; the owner merges.
- Kill criteria: two consecutive slices >3x estimate -> stop and report.

## Human gates (stop and report)
Plan approval; any production deploy / release (#67); anything customer-facing; credential or customer-data change; any non-MIT dependency; merging PRs.


## Standing constraint (added 2026-12-08, D27)

Keep the v0.1.2 icon and agent personality: the two-eyed face, its four presets
(default `visor`), eight moods and the design-language rules for the shell and
waits. They are missing from the alpha plan and tickets, so ticket #106 carries
the port. Until it lands, no task may remove or restyle the rail brand mark or
introduce new gradients, glows or colour values (reuse the shell's existing class
strings; #106 moves them to semantic tokens).
