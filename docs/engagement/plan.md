# Plan: wave 1 (rev 2, 2026-12-08, amended after advisor review: CHANGES)

Inputs: engagement-brief.md, system-map.md, GitHub issues, docs/alpha-transition-plan.md. Unblocked work tickets: **#35** and **#59** only (#1/#6/#12 are parent specs; advisor confirmed).
Owner choices recorded (decisions.md D6-D9): CSV now / xlsx at #76; SQLite snapshot baseline; explicit-check-only updater; `@vitest/coverage-v8` in the #35 PR.

## Gate
**No writing agent starts until the owner approves this revision.** After approval the orchestrator posts the acceptance criteria below as a comment on #35 and #59.

## Dispatch order
1. Done: recon (system-map.md), advisor plan review.
2. **Owner approves rev 2** (human gate).
3. **Parallel, writing, separate git worktrees** (`corepack pnpm install` in each; `pnpm` is not on PATH):
   - `builder` (OpenAI) -> #35, branch `ticket/35-workbook-delta`.
   - `integrator` (OpenAI) -> #59, branch `ticket/59-updater-test-feed`.
   - Shared-file overlap (append-only): `src/shared/{ipc-channels,ipc-contract,desk-api}.ts`, `src/preload/index.ts`, `src/main/{ipc,index}.ts`, `src/main/database/{schema,settings-repository}.ts` + migrations, `package.json`, `pnpm-lock.yaml`, `electron-builder.yml`.
4. **Checkpoint 1:** `verifier` (Anthropic) reviews each PR diff and runs the checks. Compare wall-clock against estimates (kill rule below).
5. **Merge + rebase protocol:** owner merges the first PR. The second PR's agent rebases, regenerates the lockfile with `pnpm install`, re-runs `pnpm check` + packaged E2E; `verifier` re-reviews the rebased diff. Agents resolve conflicts, not the owner.
6. Failures after 3 attempts -> `debugger` (OpenAI/non-Anthropic only), never an Anthropic model writing code.
7. **Final gate:** `advisor` reviews both PRs; orchestrator reports; owner merges.

## Estimates and kill check
Agent wall-clock to a verified PR: Task A ~60 min, Task B ~60 min. If a task exceeds 3x (3 h) or hits a retry cap, stop and report numbers. Two consecutive over-3x slices => stop (engagement-brief kill rule).

## Task A: #35 Sample workbook + 24h delta (builder)
Goal: the agent reads a sample workbook and computes what changed in the last 24h; consumed later by #36.
Design (owner-decided):
- Sample workbook = **synthetic CSV** (columns incl. stable row id, text, integer cents for money, ISO-8601 UTC timestamp); committed under a test-fixture folder. xlsx reader is deferred to #76.
- Baseline = **new Drizzle table** (migration via `pnpm db:generate`) holding workbook row snapshots with `captured_at` (UTC epoch ms) in the app data dir only. Window = absolute UTC `[now - 86_400_000, now]`; `now` injected.
- Delta is **new TS-only logic**; no Python equivalent to characterize, so harness parity does not apply (record in PR). Data-semantics edge cases are covered by unit tests.
Acceptance (all runnable):
- [ ] Pure `computeDelta(previous, current, now)` returns added/removed/changed rows within the window; unit tests: empty, unicode, ints > 2^53 (as strings/bigint, never `Number`), money as integer cents, no-change, row at exactly the window edge, local-DST-change dates still behave identically (UTC epoch).
- [ ] Row identity = id column; "changed" = any non-id field differs by canonical equality (state this in code comments/PR).
- [ ] Integration test: point the data source at the fixture folder, call the delta through the IPC handler, assert a committed expected JSON.
- [ ] Zod-validated typed IPC (`{ok,data|error}`), contract in `src/shared`, handler in `src/main/ipc.ts`, preload named function only; main-process sender validation retained.
- [ ] Parsing is off the UI-blocking path where practical (CSV size is small; note any sync parsing in the PR).
- [ ] New runtime dep (CSV parser, only if used; prefer a maintained MIT one like `csv-parse`): license check of the **full transitive tree**, recorded in the PR; any non-MIT transitive (ISC/BSD/Apache) -> owner approval before merge. Add dev dep `@vitest/coverage-v8` (MIT) in this PR only.
- [ ] `corepack pnpm check` green; `pnpm vitest run --coverage --coverage.include=<new files>` >= 80% lines on new files; `pnpm dist:dir` + `pnpm test:e2e` green with any new runtime dep loaded (`electron-builder.yml` `files` updated if needed).
- [ ] No HTTP, no `eval`, no data leaves the machine. Conventional commits; PR `Closes #35`.

## Task B: #59 Updater against a test feed (integrator)
Goal: the app checks, downloads and prepares install from a feed (foundation for #60/#61/#62).
Design (owner-decided + advisor):
- `electron-updater` (MIT; report transitive licenses, e.g. `semver` ISC => owner approval) behind an `Updater` service interface (fakeable).
- **Explicit check only:** no check at startup or on a timer. Feed URL from config; **HTTPS-only** outside tests; the loopback HTTP feed server exists **only in tests**, never in the app. Whether update checks are logged in the #55 outbound ledger is an **open owner decision** (statement 7), recorded in decisions.md, not solved here.
- Alpha channel: setting key `update_channel` in `meta` settings (`settings-repository.ts`), values `alpha` | `stable`, default `alpha` in alpha builds; `allowPrerelease` follows it.
- Fixture versions: `0.2.0-alpha.1` (installed/current) and `0.2.0-alpha.2` (available); dev config via `forceDevUpdateConfig`/`dev-app-update.yml` as needed.
Acceptance (all runnable):
- [ ] Integration test (Vitest or Playwright) drives check -> download against a loopback feed and asserts `update-available` then `update-downloaded`.
- [ ] Negative test: sha512 mismatch is rejected.
- [ ] Install is exposed only via explicit action; test asserts `quitAndInstall` is called on that action and not otherwise. Real install proof stays in #64-#66.
- [ ] Zod-validated typed IPC for check/download/install state and channel get/set; renderer never touches updater APIs.
- [ ] Test asserting no network call occurs on app start (no auto-check).
- [ ] `corepack pnpm check` green; coverage >= 80% on new files (after rebasing onto the coverage provider from #35's PR; until then run unit tests only and say so); `pnpm dist:dir` + `pnpm test:e2e` green with `electron-updater` loaded. Any `electron-builder.yml` change keeps `--publish never`; `.github/workflows` untouched.
- [ ] PR `Closes #59`. Out of scope: update UI (#60), rollback (#61), E2E statement 8 (#62).

## Risks
- Unknown real workbook format; revisit at #76.
- Both PRs touch package.json/lockfile: resolved by the rebase protocol, not by the owner.
- Updater install behaviour on unsigned builds unverified until #64-#66.
- Statement 7 vs update egress: owner decision pending (ledger).

## Unlock after wave 1
#35 -> #36 -> #37 -> #38. #59 -> #60 -> #61 -> #62. Re-plan then; recon not repeated.
