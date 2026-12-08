# Todos / dispatch list

Last updated 2026-12-08 ~16:5x, after #38 merged.

## Closed waves

- **Wave 1** (#35 workbook delta, #59 updater): merged, issues closed.
- **Wave 2** (#36 opening brief, #60 update panel): merged, issues closed.
- **#106 face + icon**: closed complete-by-exception (D34, criterion table on the issue).
- **Wave 3** (#112 CSV hardening, #117 Linux e2e, slice C rail face): merged. #115 stopped and discarded (D60).
- **#104** per-source workbook snapshots: merged (`1c173d0`), #127 filed for abandoned-source retention.
- **#37** degraded desk states: merged (`2446ced`), ARIA hole closed by a review test.
- **#38** packaged opening-brief e2e: merged (`1903fea`), issue closed. First run was green on all six jobs including Windows `smoke` and `linux-e2e`.

## In flight

- **#39** ask box + streaming answer - **PR #132** (branch `ticket/39-ask-streaming`, head `b9c1933`). Verifier PASS after one FAIL round; 1391 passed / 1 skipped, packaged e2e 13 + 1 new ask spec, `harness:diff` 22/23/0. Awaiting CI.

## Queue (order matters)

#39 -> #40 -> #41 -> #42 -> #43..#46 (#8), #47..#49 (#9), #50/#51 (#10), #55..#58 (#11)

- **#40 then #41, in series** - not parallel. Both add variants to the same discriminated union in `shared/ipc-contract`, which is exactly where two independently green PRs drift when combined.
- **#40** must reconcile its "assumptions about #39" list against the shipped contract (D70): `ask:event` carries `chunk`/`end` only; sources ride the `complete` end payload.
- **#42** reuses #39's SSE stub; the builder's spec-42 assumption list has already been corrected once (it invented `sources`/`action`/`complete` event types that do not exist).
- **Migrations are sequential.** #39's 0005 is in flight; the next migration (conversation persistence, if ever) is 0006 and must not start until 0005 has merged.

## Follow-ups filed this round (all `needs-triage`)

| Issue | What |
| --- | --- |
| #104 | closed by #128 |
| #109 | renderer shell to semantic tokens (paused by D63) |
| #113 | desk health signal for blocked-at-rest (paused by D63) |
| #120 | worker-side CSV parse (deferred, D61) |
| #121 | real Linux icon contract (AppImage/deb desktop entry) |
| #122 | coverage ratchet, non-blocking (D59) |
| #126 | model-written opening brief, blocked by #55 |
| #127 | prune snapshots for abandoned data sources |
| #133 | unify ask/stream deadlines, tidy model-client seams (#39 minors) |

## Lessons that changed how work is dispatched

1. **Locked tests do not prove conformance.** Four separate tickets found behaviour that survived the whole locked suite: an unstable wait-claim id (#119), a guard deletion (#36), a missing deadline layer (#39), a false-green timeout row (#39). Every implementation round now ends with negative controls, and the reviewer's tests are the ones that bite.
2. **Only the checker may amend the checker's tests.** Four times this round a decision changed underneath a guard (#39 enum order, endpoint redaction, byte columns, error-code tail). Each time a *fresh* verifier amended the guard in the open, with a reason and a control proving it still catches what it was written for. The implementer never edits the constraint on its own code.
3. **A network observer cannot prove absence of egress.** CSP blocks renderer `fetch` before a `webRequest` hook fires, and main-process `fetch` is invisible to it. Both egress mutations passed in #38's suite. Egress evidence is the ledger (#39/D66), not an observer.
4. **Service-owned timeouts, not adapter-owned.** #39's timeout tests all passed while the service had no timeouts, because they ran through the one adapter that had them. Any other provider would hang forever and block the queue.
5. **Measure refactors by uncovered lines, not percentages.** After a file split the denominator changes (#115).
6. **Never rebase a branch an agent is working in** (D40), and **never leave scratch files in a worktree source tree** - they break Biome in `pnpm check` and have blocked two agents.

## Open questions for the owner

1. #38's "recorded real-endpoint run" moved to #126 (blocked by #55) - confirm when #6 closes.
2. #42's test-package seam (a separately compiled test build) needs sign-off before its builder starts.
3. Windows runtime evidence is still only the `smoke` job; Linux has packaged e2e but no updater/install path.
