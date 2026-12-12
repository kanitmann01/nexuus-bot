# North Star platform evidence

This record describes what the pipeline produces, not a claim that any particular
run passed. The North Star proof standard requires a fresh-profile run on each of
Windows, macOS and Linux, with screenshots and JSON assertions retained for each
run. A green CI job alone is not a dogfood proof. CI currently retries failed
Playwright tests once; a retry to green does not meet the no-re-running standard.

The packaged specs run in CI jobs `smoke` (Windows), `macos-e2e` (macOS) and
`linux-e2e` (Linux). Evidence is written to `test-results/` in the job.
Only on failure do these jobs upload it in their `playwright-results` artifacts
for seven days; successful job evidence is not retained. The `real-install` job
does not upload its results. A green job is therefore not a retained proof.

1. **Arrival:** `e2e/arrival.spec.ts` runs on all three in the packaged jobs and
   produces `arrival.png` and `arrival.json`. It checks the two asks and the
   absence of Python in the app's process tree, not a clean-machine install.
   The Windows `real-install` job separately writes results in the job; it does
   not establish clean-machine arrival on all platforms or retain its results.
2. **It already knows:** `e2e/brief.spec.ts` exercises the opening brief and
   workbook changes on all three packaged jobs, writing `brief.png` but no
   JSON assertion log. It has no configured model. The real-model
   `evals/brief.eval.ts` is part of `pnpm eval`, not run by any CI job; it has
   no CI artifact. Agent-authored prioritisation is not established.
3. **One conversation:** `e2e/ask.spec.ts` runs on all three packaged jobs and
   writes `ask-approve.png`, `ask-dismiss.png` and `ask-evidence.json`.
   `e2e/ask-tools.spec.ts` drives a two-round ask against the stub: the first
   reply calls `read-store` for the inbox, the second answer names the item it
   read, and the run records two `ask` rows in `model_calls`.
   `e2e/ask-mail.spec.ts` drives a reply that saves a draft and hands it off
   through a patched shell, and a file that retires the thread. The app never
   sends mail, no real mail client was exercised (the shell is patched), and
   no real model has proposed these actions. The 10 second open bound settles
   the outcome but cannot cancel the call, so a slow client may still open a
   window later. The new eval scenarios for the agent tools are wired into
   `pnpm eval` but have not been run against a real model. The endpoint is
   stubbed; this does not establish real-model tool choices or all the
   statement's tools and limits.
4. **It remembers:** `e2e/memory-learning.spec.ts` runs on all three packaged
   jobs and writes step screenshots and JSON plus `memory-evidence.json`.
   The endpoint is stubbed and the first memory is seeded, so autonomous capture
   through the gate and real-model behaviour are not established.
5. **It improves:** `evals/learning.eval.ts` runs real-model learning scenarios
   with `pnpm eval` when an endpoint and key are configured. No CI job runs it
   on any platform and no CI artifact is retained. A manual run writes
   `test-results/eval/learning-report.json` by default; it is not a packaged
   per-platform screenshot and JSON proof. Learning remains unproven.
6. **Interconnected:** `e2e/statement-6.spec.ts` runs on all three packaged jobs
   and writes `statement-6*.png` and `statement-6*.json`. The model is stubbed
   and the spec places the calendar file itself. `e2e/calendar-connect.spec.ts`
   proves a real profile can choose, refuse, persist and recover a calendar
   file. Real-model behaviour remains unproven.
7. **Nothing leaves:** `e2e/ledger.spec.ts` runs on all three packaged jobs and
   writes `statement-7-ledger.png` and `statement-7-ledger.json`. It exercises
   a stub endpoint, blocked unconfigured calls and the visible ledger, which
   shows the request and response text, bounded at 256 KiB per field with a
   truncated flag. Visibility of what was sent is shown; a dogfood run of the
   full no-egress statement is still missing.
8. **Self-healing:** `e2e/update-statement-8.spec.ts` runs only on Windows in
   `smoke`, writing `statement-8*.png` and `statement-8*.json`; it skips on
   macOS and Linux and also skips without OpenSSL. Its final install launch is
   stubbed. Windows `real-install` separately exercises real NSIS installs and
   rollback of throwaway builds, without retaining its results. Installed
   builds now bake their update feed URL and the release workflow is set up to
   deploy the channel metadata to GitHub Pages, but the deploy job has not run
   on a real tag push and Pages is not enabled yet.
   `e2e/updater-unconfigured.spec.ts` shows an unpacked build has no feed and a
   disabled Check on every platform. There is still no shipped-build update
   proof; macOS install is disabled until signing and Linux has no updater path.
