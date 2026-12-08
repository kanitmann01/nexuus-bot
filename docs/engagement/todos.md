# Todos / dispatch list

## Wave 1
- [x] recon (system-map.md), advisor plan review (CHANGES -> plan rev 2)
- [x] **Owner approved plan rev 2** (gate)
- [x] Criteria posted as comments on #35, #59
- [ ] recon: system map -> system-map.md (read-only)
- [ ] advisor: plan review of plan.md (read-only)
- [ ] verifier: #35 tests first (RED) -> then builder implements (resume session 2026-12-08T15-21-38-990Z_01b8d996...) -> verifier re-run
- [ ] builder: #35 Sample workbook + 24h delta (worktree ticket/35-workbook-delta)
- [ ] integrator: #59 Updater against a test feed (worktree ticket/59-updater-test-feed)
- [ ] verifier (Anthropic) on each PR diff
- [ ] advisor final review

## Queue (blocked; unlock order)
#35 -> #36 -> #37 -> #38 (E2E st.2) -> #6 -> #39..#42 (#7) -> #43..#46 (#8), #47..#49 (#9), #50/#51 (#10), #55..#58 (#11)
#59 -> #60 -> #61 -> #62 (E2E st.8, #12)
#63..#68 (#13: path doc, 3-platform proof, release) -> #69..#81 (#14-#17)

## Open questions
- Where is the Python oracle repo / a sample workbook for #35? (harness README mentions `--oracle-repo`; path not in this repo.)
- Which updater feed for #59 tests (local file/generic provider vs GitHub)? Default assumption: local generic-provider test feed.

## Wave 1 status (2026-12-08 ~11:05)
- [x] #35 PR #103 — verifier PASS (405 tests, 96.87% line coverage on new files)
- [x] #59 PR #102 — verifier PASS after 2 fix rounds; all 5 CI jobs green
- [x] advisor final review (fresh spawn per D15): GO, D17
- [x] #103 merged (ce4f73a) by owner instruction; #35 closed
- [x] #59 rebased onto ce4f73a (b914177), argparse excluded, coverage measured, fresh verifier PASS, CI 5/5 green
- [ ] OWNER GATE: merge #102 (agent does not merge unasked)
- [ ] open owner decisions: non-MIT licenses (semver ISC, sax+graceful-fs BlueOak, argparse Python-2.0); feed URL env var; #55 ledger scope

## Wave 2 (plan rev 4)
- [x] Advisor plan review: CHANGES, applied (rev 4)
- [x] Owner gates answered: D20 deterministic brief, D21 explicit check, D22 darwin install off, D23 follow-up issue
- [x] spec-36-interfaces.md, spec-60-interfaces.md written
- [x] Follow-up issue for D23: #104 (needs-triage)
- [ ] #36: verifier-36-tests (RED) -> builder-36 -> verifier-36-review -> PR
- [ ] #60: integrator-60 -> verifier-60 -> PR
- [ ] Owner merges #36, then #60 rebases + fresh verifier
- [ ] Advisor final review of wave 2 (fresh spawn)
- [ ] Engagement docs PR (docs/engagement-wave2), owner merges
- [x] #106 scope and timing decided (D28): full parity, next wave, before recordings
- [x] recon-face-port -> system-map-106.md (orchestrator read the source directly after the agent returned mostly UNVERIFIED)
- [x] spec-106-interfaces.md + plan rev 5 written
- [ ] advisor plan review of rev 5, then owner approval, then verifier RED tests for slices A and B
- [x] #36 RED tests: commit 9f8164b (verifier-36-tests PASS, reference impl 668 tests green, 6 mutants killed)
- [x] #36 builder-36 against 9f8164b -> PR #108 (HEAD 1271e55, no test edits, 10 files +345/-1, CI 5/5 green, e2e 7/7)
- [ ] verifier-36-review (fresh) on PR #108
- [ ] #60 PR #107: verifier-60-review (fresh) running
- [x] advisor plan review of rev 5 -> CHANGES; blockers closed in rev 5b (D31 licence, D32 tests, D33 estimates)
- [ ] owner: approve `face-port-exceptions.md` (blocked at rest is the only real cut) and the icon approach
- [ ] open follow-up: shell to semantic tokens (D30)
- [ ] dispatch verifier RED tests for A and B1, then builders
- [x] verifier-36-review PASS (no blockers; added review tests for the stale guard and the null baseline)
- [x] verifier-60-review PASS (no blockers; its test commit also closes the untested D22 wiring)
- [x] pushed verifier commits 4167dfa (#108) and 5a7264c (#107); restored arrival-gate.test.tsx (b93730f)
- [ ] integrator-60-fixes: unsigned warning + no dead end after Not now + PR body corrections
- [ ] OWNER GATE: merge #108, then #107 rebases onto main and a fresh verifier re-checks
- [x] #106 B1 RED tests: commit 0b75d0f (parity golden + tokens/face CSS fixtures); satisfiability proven green with the verbatim source modules, no type narrowing needed; 7 mutation controls caught
- [x] #108 merged as b996b5f, issue #36 closed; #107 rebasing onto it
- [x] #106 A RED tests: ae39727 (icon-config.test.ts 9/9 RED, packaged-icons.spec.ts 1 RED/1 vacuous on darwin/1 linux-skip); generator proven; no toolset fetched
- [x] #106 B1 builder done: PR #110 bebad5b, 646 tests, 100% coverage on the three modules, all five CI jobs green
- [x] verifier-110-review PASS (no relapse of the source quirk, 10 negative controls caught, golden re-derived from source)
- [ ] before slice C: one `pnpm dev` eyeball for native scrollbar/form changes from `color-scheme: dark` (D37)
- [ ] #106 A: builder implementing (svg + title, generator, committed binaries, yml, window icon, favicon)
- [ ] fresh verifier recheck of the rebased #107 (must cover the post-review fix b245ff2)
- [x] #107 merged as 3fd3d09, #60 closed -> wave 2 done
- [x] #110 rebased (6226c5c) content-identical, all CI green
- [x] #111 rebased (775347c) + review commit a3b9382, all CI green
- [ ] OWNER GATE: merge #110 (B1 tokens/tables) and #111 (icon)
- [ ] next: B2 brain/store/components/hooks (~150 min), then C rail face + wait lighting, then #105 docs PR
- [ ] follow-ups to open/close: #109 shell tokens, desk-health (blocked at rest), 50k-row CSV read cap
- [x] #110 and #111 merged (main b5aab4f); #106 status comment posted with the four-slice table
- [x] exception rows settled (D34 -> #113, D30 -> #109); #112 CSV cap, #113 desk health filed
- [ ] #105 docs PR: checks running on cc8a9e4 (5 jobs), then owner merge gate
- [ ] B2 RED tests (verifier-106b2-tests) -> builder -> review -> merge
- [ ] C: rail face + wait lighting after B2
- [x] B2 RED tests d5542af (94 tests, brain trace from source, satisfiability proven)
- [x] B2 builder: PR #114 c4a44c0, 1,070 tests, brain 90.5% / store 97.3% / AgentFace 96.6%, CI green
- [ ] verifier-114-review, then owner gate (#114 + docs #105)
- [ ] C spec corrected: no collapsed rail in the target; useIpcResult claimId = useId(), optional {label}
- [x] verifier-114-review PASS with minors; review commit 33d1ffa pushed to #114; D41/D42 recorded; follow-up #115 (split brain.ts)
- [ ] owner gate: #114 (B2) and docs #105, then slice C RED tests
- [x] #114 (B2) and #105 (docs) merged; main 6f9bedb; #115 (split brain.ts) filed
- [x] C spec rewritten: waits wired where they live (D44), failures end quietly (D43), real-browser e2e added
- [ ] C RED tests (fresh verifier) -> builder -> review -> owner gate; then close #106 with a criteria-to-evidence table
- [x] C RED tests 18de452 (63 unit + 3 e2e), satisfiability proven (D47); the store `releaseWait` quiet fix is D46
- [ ] C builder implements 5 files; then a fresh review verifier must add a store-level `releaseWait` quiet test
- [ ] parallel wave: #112 RED tests (retry), #115 brain split, #117 Linux e2e
- [x] #117 Ubuntu e2e: first run 2 passed/2 skipped/8 failed, all environment; D48 allows CI-only keyring/icon-theme packages with a 2-attempt time-box
- [x] #112 RED tests d05f5ed (34 tests, 16 red); scope split to #120 (parse off-thread); async ripple needs a verifier amend pass (D49, D50)
- [x] #117 Linux e2e: keyring+icon-theme provisioning works (9 passed/2 skipped); only `getFileIcon` on an extensionless binary fails, win32-only gate approved (D51, #121 follow-up)
- [x] #118 Linux e2e gate: 9 passed / 3 platform-named skips, red-before-green proven; two test-side edits disclosed on the PR (D52)
- [x] #119 reviewed PASS (no blockers, 27 review tests); locked-test gap on claim-id stability closed by review tests (D54); no coverage gate exists - corrected in D53, follow-up #122
- [ ] #119 fix round: latch the UpdatePanel label, let FirstRunGate opt out of the claim (D55)
- [x] #119 Fix 2 withdrawn (D56): reviewer tests require the gate claim; rare done pulse accepted and documented. Fix 1 (label latch) still to do
- [x] #119 Fix 1 landed 560c2a6, CI on new head; #123 (#112) green on all five jobs, quiet re-measurement + review dispatched (D57, D58)

## Rev 6 - manager brief (2026-12-08, supersedes the wave plan)

- [x] Land #118, #119 and docs #116 (f6c6c01, 5623446, c7103c0)
- [x] Stop #115: close PR #124, close the issue, keep `brain.ts` at 802 lines (D60)
- [x] Record the brief's decisions (D59-D65)
- [ ] Rework #112/#123 to a synchronous read: keep the 20 MiB cap and parse-once, drop async and the worker (D61)
- [ ] Triage #104 early (data-integrity: snapshots keyed per data-source path)
- [ ] Paused: #109, #113, #115, #120, #122
- [ ] Then North Star statements in order: #37 first, acceptance criteria written before building
- [ ] Before #76: check overlap with #112/#120
- [ ] Delete `harness/python`, `harness/shadow`, `brain-trace.json`, `face-parity.json` once #79 is in sight; no new goldens (D59b)
