# Alpha transition plan: Nexuus Bot, Python → TypeScript Electron

Status: final plan, aligned 2026-12-08 with the owner (grill log: `grill-log.md`).
This molds a generic transition plan into this project's case. The generic bones are kept where they earn it; everything that assumed a different product, team or scope is rewritten.

---

## 0. The plan in one paragraph

Nexuus Bot moves to a TypeScript-first desktop stack: **Electron + React** for the shell and UI, **Node/TypeScript** for the backend, **typed IPC** between them (no localhost HTTP in the app). The transition is a **strangler-fig port** from the Python app: during the crossing, the Electron app may run the Python backend as a **transitional sidecar**, and each ported slice deletes its Python counterpart until Python is retired. Parity is demanded where errors are silent and expensive (data semantics: integers, money, datetimes, JSON, sorting, error codes), and is deliberately **not** demanded for interaction surfaces, which are rebuilt **North Star-first**: agent-driven, interconnected, self-improving, click-free. Alpha means the transition: internal dogfood on Windows, macOS and Linux, everything in play, fresh data. The alpha proof standard is the eight-statement North Star path in §7.

---

## 1. What we verified about this project

- **Product:** a local-first, single-user web workspace. Python `ThreadingHTTPServer` on 127.0.0.1 (port 8765 preferred) serving a React 19 + Vite SPA; packaged with Nuitka or an embedded-Python portable lane.
- **Code:** `src/nexuusbot` 83,152 LOC Python; `tests/` 106,591 LOC Python (~4,220 tests, last run 4,272 passed / 4 skipped); `frontend/src` 52,770 LOC TS/TSX (already React).
- **Data:** 16 SQLite stores under `~/.agent-desk` (or `AGENTDESK_DATA`) plus OS keychain secrets.
- **Release:** v0.1.2 in sync everywhere; tags v0.1.0–v0.1.2; `.github/workflows/release.yml` fires on any `v*` tag and publishes four platform lanes, SHA256SUMS, SBOM and a Pages deploy; no prerelease handling; no CHANGELOG.
- **Gate:** `python tools/ci_local.py` (grammar, pytest, tsc, Vitest, licenses, registry, brand-leak) ~140s; browser walk and demo readiness as proof nets.
- **Machine:** Node v24.16.0, npm 11.13, pnpm 11.15.1 available.
- **Stale documents:** `MVP.md`, the specs and the roadmap docs are historical context, not current truth. They are not the scope boundary for this transition.

---

## 2. Decisions (aligned)

| # | Decision |
|---|---|
| Q1 | Slice done = parity for data semantics; UI/agent surfaces judged by the North Star path |
| Q2 | Python sidecar allowed during transition, deleted slice by slice; end state fully TS |
| Q3 | New repository `nexuus-bot` for the Electron app (not this repo, not `agent-desk`) |
| Q4 | Fresh UI scaffold, rebuilt North Star-first (the existing 52k LOC frontend is reference, not the base) |
| Q5 | Owner + orchestrator do all the work; no teammate in the loop |
| Q6 | Acceptance path is a fresh North Star path (§7), not the stale eight-step walk |
| Q7 | Same data stores and semantics, re-expressed in TS/Drizzle; redesigns are logged exceptions |
| Q8 | Typed IPC only; no localhost HTTP in the Electron app |
| Q9 | Marketplace/Studio rebuilt, late in the sequence |
| Q10 | Unsigned builds with documented bypass for now; signing before external users |
| Q11 | Version `0.2.0-alpha.1` on an `alpha` channel; v0.1.2 stays the stable latest |
| Q12 | Kill criteria kept as a checkpoint; the owner decides if triggered |
| Q13 | Learning-roadmap section dropped |
| Q14 | No time budget given ("na"); plan by milestones, not dates |
| Q15 | North Star path adopted (see §7) |

---

## 3. Target stack

| Layer | Pick | Notes |
|---|---|---|
| Shell | Electron 45.x | Bundles Chromium 156 + Node 24.23. Pin one major; 3-major support window. |
| Frontend | React 19 + electron-vite | Scaffold: `npm create @quick-start/electron@latest -- --template react-ts`. |
| Renderer state | TanStack Query (IPC data) + zustand (UI state) + `useState` | No Redux unless the team grows. |
| Routing | React Router (HashRouter) | `BrowserRouter` breaks under `file://`. |
| Language | TypeScript strict (+ `noUncheckedIndexedAccess`, `verbatimModuleSyntax`) | Vite/esbuild emits; `tsc --noEmit` checks. |
| Toolchain runtime | Node 26 LTS for CI/tooling | Match Electron's bundled Node for native-module ABI. |
| Package manager | pnpm | One lockfile, never mix with npm. |
| Lint/format | Biome | Enforce in CI. |
| Validation | Zod | The Pydantic replacement: every IPC boundary, form, env. |
| DB | `better-sqlite3` + Drizzle ORM | Same stores/semantics as the Python app; migrations in TS. |
| Secrets | Electron `safeStorage` | Replaces Python `keyring`; per-OS keychain underneath. |
| Testing | Vitest + Testing Library + Playwright `_electron` | Plus the differential harness for data semantics. |
| Packaging | electron-builder + electron-updater | NSIS (Windows), dmg (macOS), AppImage/deb (Linux) to be finalized in Phase 0. |
| HTTP | None in the app | Only if something outside the app must call in; per Q8 that is a separate review. |

Versions are checked live at install time and pinned then; the table is the pick, not the pin.

---

## 4. Architecture

```
nexuus-bot/
├── electron/                 (electron-vite)
│   ├── main/                 <- the backend
│   │   ├── ipc/              thin ipcMain.handle adapters, zod-validated
│   │   ├── features/<x>/     service + repo + schema + test per feature
│   │   ├── db/               better-sqlite3 + Drizzle + migrations
│   │   ├── workers/          utilityProcess / worker_threads for CPU work
│   │   └── errors.ts         typed error classes + Result helpers
│   ├── preload/              contextBridge only, narrow named API (CJS under sandbox)
│   └── renderer/             React 19 + TanStack Query + zustand + HashRouter
└── shared/                   IPC contract types + zod schemas (types only in contract.ts)
```

Rules:
- The renderer never sees `ipcRenderer`; preload exposes named functions only.
- Main validates sender origin and payload (zod) on every channel.
- IPC errors return `{ ok, data | error }` envelopes (thrown errors lose custom properties across the bridge).
- The main process never blocks; CPU work goes to `utilityProcess`/`worker_threads`.
- No `eval`, no remote content in the renderer, sandbox on.

---

## 5. Migration phases

**Phase 0 — repo and oracle (first).**
Create `nexuus-bot`, scaffold electron-vite, stand up CI (Biome, tsc, Vitest, package every gate). Inventory the Python surface: the 16 stores with schemas, routes, modules, LOC per area. Write the data-semantics corpus: fixtures + canonical serializer + expected outputs captured from Python. Skeleton differential harness (Python runner, TS runner, diff report with minimal paths and a `known-diffs.jsonl` with owners and expiry). Record the migration log and the first ADR.

**Phase 1 — pilot slice.**
The thinnest end-to-end Read slice against the sidecar: Electron boots, opens a fresh data folder, reads one store, renders it, IPC validated by zod. Run the harness on that store's semantics. Flip the route, then delete the Python slice's exposure. Retro: measure real LOC/day and re-derive estimates.

**Phase 2 — the agent core (North Star).**
Build the conversation surface and the agent loop the North Star demands: streaming answer, sources, approval cards, memory that applies, accept/dismiss feedback, day-2 recall. Data semantics come from the harness; UX from the North Star path.

**Phase 3 — bulk reads and writes.**
Repeat per slice: port → conform → dogfood → delete. Writes and state last; ownership of each store moves once.

**Phase 4 — the world: mail, calendar, plugins, activity.**
Platform integrations (Outlook/notification feeder, calendar file/reminders) are slices with real-machine proofs on all three platforms.

**Phase 5 — Marketplace/Studio, late.**
Rebuild after the desk feels like an agent. Their trust model (signatures, anchors, digests) is data-semantics territory: harness it.

**Phase 6 — retirement.**
Delete the sidecar, remove flags and facade branches, prune the old repo's shipping path, update runbooks. Alpha dogfood continues on the pure-TS app.

Hard rules:
- A slice is done when the Python code is **deleted**, not when TS is live.
- Every migration flag gets a removal ticket at creation.
- Port vertical slices (store/route + service + tests + contract), never layers.
- New features go to TS only; Python gets bugfixes only during the crossing.

---

## 6. Parity: what is held, what is not

### 6.1 Definition of done per slice (Q1)

Data semantics use parity levels:

| Level | Evidence |
|---|---|
| P0 | `tsc --noEmit` clean, zod at the boundary |
| P1 | Ported unit tests pass on the happy path |
| P2 | Shared golden corpus passes (edges, empty, unicode, big numbers) |
| P3 | Error semantics match by class/code, timeouts and retries match |
| P4 | Performance within an agreed budget of the baseline |
| P5 | Migration-log row closed, API/behavior diff reviewed |

A data-layer module is done at **P5**. An interaction surface is done when its part of the North Star path works and is recorded (§7) — parity levels do not apply to it.

### 6.2 The techniques that earn their keep here

1. Characterization tests on the Python side first (bugs included) before touching anything.
2. Shared-corpus differential harness in CI: one corpus, one canonical serializer, two runners, one diff report; `known-diffs.jsonl` with owners and expiry dates.
3. Strict tsc + Biome + zod boundaries.
4. Property tests written as the same properties twice (round-trip, invariants, idempotence), not the same tests twice.
5. Shadow runs against real data folders before flipping a slice.

### 6.3 What commonly breaks (JS pitfalls, ranked for this port)

| Risk | Example | Severity |
|---|---|---|
| Int precision | `9007199254740993` prints wrong past 2^53-1; `JSON.parse` loses it | Critical |
| Money floats | `0.1 + 0.2`; use integer cents or decimal.js | Critical |
| Datetime | JS `Date` is ms epoch, months 0-based, DST arithmetic wrong; `new Date("2026-02-30")` rolls over silently | Critical |
| JSON | Python emits `NaN`/`Infinity` (invalid JSON), escapes unicode; JS emits `null`, keeps unicode | Critical |
| Bare `.sort()` | `[10,9,1].sort()` → `[1,10,9]` (string compare) and mutates | Critical |
| Truthiness | `[]`/`{}` are truthy in JS; `NaN` is falsy | High |
| Unicode | `"👍".length === 2` (UTF-16) vs Python code points | High |
| Dict order | JS objects hoist integer-like keys; `Map` preserves insertion | High |
| `None` vs `null`/`undefined` | Two absences; `undefined` vanishes from JSON | High |
| Exceptions | Anything thrown; `catch` is `unknown`; `1/0` is `Infinity` | High |

Policy: bug-for-bug compatibility in the data layer first, improvements in separate PRs, `bugs-found-while-porting.md` for every suspicious behavior.

### 6.4 Practice parity (idiom map)

| Python | TypeScript |
|---|---|
| type hints + mypy | strict TS + zod at I/O boundaries |
| `@dataclass` / Pydantic | `interface` + zod schema (`z.infer`) |
| `Enum` | `as const` object + literal union |
| `Optional[T]` | `T \| undefined` (and `null`), one policy at boundaries |
| `dict[str, int]` | `Record<string, number>` or `Map` |
| `with` context manager | `try/finally` or `using` |
| pytest fixture / `conftest.py` | `beforeEach` / `test.extend` / `setupFiles` |
| `monkeypatch` | `vi.spyOn` / `vi.mock` |
| `sorted(xs, key=f)` | `xs.toSorted((a,b) => ...)` |
| `pickle` | JSON / `structuredClone` (never pickle across languages) |

---

## 7. The North Star path (alpha proof standard)

Adopted 2026-12-08. The alpha proves these eight statements, on Windows, macOS and Linux, recorded per run (screenshots + JSON assertions), on a fresh data folder:

1. **Arrival.** Install on a clean machine, launch, no Python anywhere; the desk asks only for the AI key and what data to read.
2. **It already knows.** On open, the agent says what changed and what matters (workbook delta, calendar, inbox) without being asked, and it writes that brief itself from what it knows about Kanit and his data rather than filling a fixed template. It decides what matters, says why, and asks nothing to do it.
3. **One conversation.** The agent has tools: it can read the stores, read, write and forget memory, create and edit its own skills, propose actions, and schedule its own follow-ups and reflection. When and why it uses them is its call. Ask anything; the answer streams with the sources it read; a proposed action (send, reply, file) arrives as an approval card. The limits are hard: a memory write only happens through the memory gate with a stated reason, every model call is in the ledger before it is made, every action needs Kanit's approval, and nothing leaves the machine (statement 7).
4. **It remembers.** Memory is a tool the agent uses with a stated reason, through the memory gate. It decides what is worth keeping, names what it used in an answer, and correct/forget still work.
5. **It improves.** Model weights never change; the agent's own memory, beliefs and skills do, continuously, from Kanit's interactions - what he accepts, dismisses, corrects, edits and ignores - and from its own runs, Hermes-style. It can explain why it changed, and day 2 builds on what it learned, not only on the decisions it logged.
6. **Interconnected.** Workbook, calendar and mail inform each other in one view of the work.
7. **Nothing leaves.** Data stays local; only the configured model endpoint is called; what was sent is visible.
8. **Self-healing.** A fix or update shows its diff and a rollback.

**Test standard.** Learning is judged by behaviour: scenario evals on the real model show the agent learned things nobody told it, can explain why it changed, and its skills improved over time. Deterministic tests cover only the limits: gate-only writes, ledger before every call, correct/forget, no repeat of a dismissed action, and nothing leaving the machine.

The path is the acceptance net. Wording can be refined together; the statements can only be replaced by an explicit owner decision.

---

## 8. Release and versioning

- **Version:** `0.2.0-alpha.1`, then `-alpha.N` per dogfood build.
- **Channel:** `alpha` only. GitHub releases marked **prerelease**; `releases/latest` remains v0.1.2 so the old app's download links and site do not move.
- **Updater:** electron-updater with the alpha channel; the app installs prereleases only when the alpha channel is enabled.
- **Artifacts:** NSIS (Windows), dmg (macOS), AppImage and/or deb (Linux) — exact formats finalized in Phase 0. Checksums + SBOM attached to every release.
- **Signing:** none for now; each artifact ships with a short bypass note (SmartScreen "More info → Run anyway", macOS `xattr -dr com.apple.quarantine /Applications/Nexuus\ Bot.app` to clear quarantine). Signing and notarization before any external user.
- **The old app:** keeps shipping v0.1.x from the current repo untouched during the crossing.

---

## 9. Effort, milestones and risk

No date commitment (Q14). Milestones:
- **M1:** `nexuus-bot` repo exists, CI green, pilot slice ported and its Python slice deleted, harness reports real diffs.
- **M2:** North Star path first half works end-to-end in Electron on Windows.
- **M3:** path works on all three platforms with sample data; alpha dogfood starts.
- **M4:** core agent loop complete (statements 1–8) on real data.
- **M5:** Marketplace/Studio rebuilt.
- **M6:** Python retired; sidecar deleted.

Calibration honesty: the generic plan's "10k-LOC backend → 2–3 months with two people" does not apply. The Python tree is 83k LOC with a 106k-LOC test oracle, and the UI is a fresh North Star build. Real velocity comes from the pilot slice (M1), not from this table.

| Risk | Mitigation |
|---|---|
| Migration never finishes | Slice deadline, stale-flag dashboard, deletion as done |
| Silent behavior changes | Corpus harness before every flip |
| Contract drift | The harness corpus and the migration log are the contract |
| Packaging surprises on 3 platforms | Package every milestone, not just dev mode |
| Dual maintenance | Time-box slices; Python gets bugfixes only |
| Weak oracle (untested Python) | Characterization tests first |
| Unsigned macOS build pain | Documented bypass now; notarize before external users |
| macOS/Linux platform integrations unverified | Real-machine proof is part of each integration slice |

**Kill criteria (checkpoint, owner decides):** if two consecutive slices run 3× over estimate, I stop and report the numbers; the decision to go hybrid stays with the owner.

---

## 10. First two weeks

- [ ] Create `nexuus-bot` (private), scaffold electron-vite react-ts, pnpm, Biome, Vitest, Playwright-electron smoke, electron-builder empty installer on all three OSes where possible.
- [ ] CI: tsc, Biome, Vitest, package artifact.
- [ ] Inventory Python: stores + schemas, routes, module LOC, keychain usage.
- [ ] Data corpus v0: fixtures per store, canonical serializer, expected outputs from Python.
- [ ] Differential harness skeleton with a diff report and `known-diffs.jsonl`.
- [ ] Pilot slice chosen and ported: one store, one IPC channel, one screen.
- [ ] Migration log first row; first ADR (IPC-only architecture, alpha channel).
- [ ] Write `docs/north-star-path.md` in the new repo from §7.

---

## 11. Open details to settle inside the plan

Not blockers; decided during Phase 0 with the owner:
- Exact packaging formats per OS.
- Whether the old repo keeps shipping during the whole crossing.
- How the alpha channel is exposed in settings (default on for alpha builds).
- Which store is the pilot slice.
- How the committed SPA bundle policy ends (the new repo builds its own renderer; the old bundle freezes).
