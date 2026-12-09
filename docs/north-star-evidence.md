# North Star platform evidence

This record describes what the pipeline produces, not a claim that any particular
run passed. The North Star proof standard requires a fresh-profile run on each of
Windows, macOS and Linux, with screenshots and JSON assertions retained for each
run. A green CI job alone is not a dogfood proof. CI currently retries failed
Playwright tests once; a retry to green does not meet the no-re-running standard.

The packaged specs run in CI jobs `smoke` (Windows), `macos-e2e` (macOS) and
`linux-e2e` (Linux). On job success, their `test-results/` files are uploaded as
GitHub Actions run artifacts `packaged-e2e-evidence-windows`,
`packaged-e2e-evidence-macos` and `packaged-e2e-evidence-linux`, respectively,
for seven days. On failure, the jobs instead retain `test-results/` in their
`playwright-results` artifacts for seven days. The Windows job also retains
`arrival-evidence`, `statement-6-evidence` and `statement-8-evidence`; Linux
also retains `statement-7-evidence-linux`, all for seven days. Uploads follow
job success, so an earlier skipped spec or later failure does not establish a
successful per-statement proof.

1. **Arrival:** `e2e/arrival.spec.ts` runs on all three in the packaged jobs and
   produces `arrival.png` and `arrival.json`. It checks the two asks and the
   absence of Python in the app's process tree, not a clean-machine install.
   The Windows `real-install` job separately retains `real-install-results`
   for seven days; it does not establish clean-machine arrival on all platforms.
2. **It already knows:** `e2e/brief.spec.ts` exercises the opening brief and
   workbook changes on all three packaged jobs, retaining `brief.png` but no
   JSON assertion log. It has no configured model. The real-model
   `evals/brief.eval.ts` is part of `pnpm eval`, not run by any CI job; it has
   no CI artifact. Agent-authored prioritisation is not established.
3. **One conversation:** `e2e/ask.spec.ts` runs on all three packaged jobs and
   retains `ask-approve.png`, `ask-dismiss.png` and `ask-evidence.json`. The
   endpoint is stubbed; this does not establish real-model tool choices or all
   the statement's tools and limits.
4. **It remembers:** `e2e/memory-learning.spec.ts` runs on all three packaged
   jobs and retains step screenshots and JSON plus `memory-evidence.json`.
   The endpoint is stubbed and the first memory is seeded, so autonomous capture
   through the gate and real-model behaviour are not established.
5. **It improves:** `evals/learning.eval.ts` runs real-model learning scenarios
   with `pnpm eval` when an endpoint and key are configured. No CI job runs it
   on any platform and no CI artifact is retained. A manual run writes
   `test-results/eval/learning-report.json` by default; it is not a packaged
   per-platform screenshot and JSON proof. Learning remains unproven.
6. **Interconnected:** `e2e/statement-6.spec.ts` runs on all three packaged jobs
   and retains `statement-6*.png` and `statement-6*.json`. The model is stubbed
   and the calendar file is placed by the test; the app cannot yet choose it.
   Real-model and real-profile behaviour remain unproven.
7. **Nothing leaves:** `e2e/ledger.spec.ts` runs on all three packaged jobs and
   retains `statement-7-ledger.png` and `statement-7-ledger.json`. It exercises
   a stub endpoint, blocked unconfigured calls and the visible metadata ledger.
   The ledger does not show request or response text, so visibility of what was
   sent and the full no-egress statement remain unproven.
8. **Self-healing:** `e2e/update-statement-8.spec.ts` runs only on Windows in
   `smoke`, retaining `statement-8*.png` and `statement-8*.json`; it skips on
   macOS and Linux and also skips without OpenSSL. Its final install launch is
   stubbed. Windows `real-install` separately exercises real NSIS installs and
   rollback of throwaway builds, retaining `real-install-results` for seven
   days. There is no shipped-build update proof; macOS install is disabled until
   signing and Linux has no updater path.
