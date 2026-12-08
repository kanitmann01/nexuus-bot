# Todos / dispatch list

Updated 2026-12-08 ~21:15. Waves 1-3 are closed; wave 4 (North Star, statement 2) is in flight.

## Done

- [x] Wave 1: #35 workbook delta (PR #103), #59 updater (PR #102) - merged, issues closed
- [x] Wave 2: #36 opening brief (PR #108), #60 update panel (PR #107) - merged, issues closed
- [x] Wave 3: slice C rail face (PR #119), Linux packaged e2e (PR #118), #112 CSV cap/single parse rework (PR #123) - merged
- [x] #106 closed complete-by-exception (icon, face, rail; blocked-at-rest deferred to #113)
- [x] #115 stopped and discarded (D60); `brain.ts` stays the verbatim 802-line port
- [x] Four owner decisions A1-A4 recorded as D66-D69; #126 (model-written brief) opened and blocked on #55
- [x] Six interface specs written and reconciled to one canonical contract (D70)

## In flight

- [ ] **#104** per-source snapshot keys - PR **#128** (branch `ticket/104-snapshot-source-key`, head `d6c331b`). Verifier PASS: 1232 passed/1 skipped, locked 26/26, packaged-app upgrade from a seeded 0003 profile run for real. Awaiting CI, then merge.
- [ ] **#37** degraded desk states - branch `ticket/37-degraded-desk`, head `7bff490`. Builder: 19/19 locked tests, 3 superseded assertions failing as predicted. `verifier-37-review` running (amend the three, ARIA hole, leak proof, negative controls).
- [ ] **docs PR** with the six reconciled specs + D66-D70 (branch `docs/specs-reconciled`).

## Queue (order matters)

#104 -> #37 -> #38 -> #6 closed -> #39 -> #40 -> #41 -> #42 -> #43..#46 (#8), #47..#49 (#9), #50/#51 (#10), #55..#58 (#11)

- **#38** packaged opening-brief e2e: stub-only, no model, fixture workbook + temp app-data dir, CONTEXT.md waived.
- **#40 then #41, in series** - not parallel (ticket dependency; both extend the ask event union).
- **#39** owns the SSE stub; #42 reuses it. #39 also carries D66's `model_calls` logging (migration 0005).
- **#104's 0004 and #39's 0005** are sequential; do not start a PR that adds a migration until #104 has merged.

## Open follow-ups (all `needs-triage`)

#104 (closed by #128), #109 renderer tokens, #113 desk health, #115 closed, #120 worker parse (deferred), #121 Linux icon, #122 coverage ratchet (non-blocking), #126 model-written brief, #127 prune abandoned sources.

## Open questions for the owner

1. #38's "recorded real-endpoint run" is satisfied by #126 now, not #38 - confirm when #6 closes.
2. #42's test-package seam (a separately compiled test build) needs sign-off before its builder starts.
3. Linux e2e runs in CI now; Windows runtime evidence is still only the `smoke` job.
