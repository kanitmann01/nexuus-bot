# Alpha transition grill log

Plan under review: generic Python -> Node/TS Electron transition plan (2026-12-08), molded to our case.

## Decided
- Q1 Definition of done per slice: parity for data semantics (differential harness on data layer + core server semantics); UI/agent surfaces redesigned North Star-first.
- Q2 Transitional Python sidecar: allowed during transition, deleted slice by slice. End state fully TS.
- Q3 New repository for the Electron app. (Does not exist yet; no nexuus-bot checkout found on disk.)
- Q4 UI: fresh scaffold in the new repo, rebuilt North Star-first (not a move of the existing 52k LOC frontend).
- Q5 Team: owner + orchestrator (pi) do all the work. No teammate in the loop.
- Q6 Acceptance path: a fresh North Star path, not the stale eight-step MVP walk.
- Q7 Data model: keep the same stores and semantics, re-expressed in TS/Drizzle; redesigns are logged exceptions.
- Q8 Renderer/backend: typed IPC only, no localhost HTTP in the Electron app.
- Q9 Marketplace/Studio: rebuild, but late in the sequence.
- Q10 Signing: none yet; unsigned builds with documented bypass; sign before external users.
- Q11 Version: 0.2.0-alpha.1 on an alpha channel; v0.1.2 stays stable latest.
- Q12 Kill criteria: checkpoint only, owner decides if triggered.
- Q13 Learning roadmap section: dropped from the plan.
- Q14 Time budget: "na" - plan by milestones, not dates.
- Q15 North Star proof path (adopted):
  1. Arrival: install on a clean machine (Win/macOS/Linux), launch, no Python; asks only for AI key and data to read.
  2. It already knows: on open, says what changed and what matters, unasked.
  3. One conversation: ask anything; streamed answer with sources; proposed action arrives as an approval card.
  4. It remembers: a stated preference changes the next answer; names what it used, correct/forget.
  5. It improves: accept/dismiss changes what comes next; day 2 refers to day 1.
  6. Interconnected: workbook, calendar and mail inform each other in one view.
  7. Nothing leaves: local data, local model calls, visible what was sent.
  8. Self-healing: a fix or update shows its diff and a rollback.
- Repo name: `nexuus-bot` (after the product), not agent-desk.

## Context facts
- Python src: 83,152 LOC; tests 106,591 LOC. Frontend TS/TSX: 52,770 LOC (already React 19 + Vite).
- 16 SQLite stores in ~/.agent-desk. Node v24.16.0, npm 11.13, pnpm 11.15.1 on this machine.
- Alpha = the platform transition; internal dogfood (owner), Windows + macOS + Linux; everything in play; fresh data start.
- North Star: personal agent, interconnected, self-improving, Hermes-like; erase click-based flows.
- Current release machinery: v0.1.2, tags v0.1.x, release.yml on v* tags (no prerelease handling), portable/Nuitka/macOS builds.
- MVP.md, specs and roadmap docs are stale: historical context, not current truth.

## Open branches
- None blocking the final plan. Exact packaging formats (NSIS/dmg/AppImage/deb) and the walk-to-North-Star mapping can be settled in the plan itself.
