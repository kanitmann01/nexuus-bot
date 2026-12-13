# Spec 38 - packaged, unasked opening brief

**Reconciled contract (2026-12-08).** Stream: [spec-39](spec-39-interfaces.md) is canonical.
A1: Main logs every model call; the key, any header value and any URL credential are never stored; request and response text are stored locally, bounded.
A2: `composeBrief` is deterministic, with no model call or narrative; narrative follows #55.
A3: `inbox.mark_read` is the single local, once-executed approval action.
A4: Conversation is window-lifetime memory only, with no history migration.

Status: **#37 is a prerequisite**. Source: #38 and its 2026-12-08 scope
decision, #6, D20, D59b, D62-D64, and `spec-36-interfaces.md`. The requested
`CONTEXT.md` does not exist on main; its read is explicitly waived in that
issue comment. `composeBrief` is deterministic: no model call or model-written
narrative. A separate follow-up after #55 owns the narrative.

## Outcome and boundary

A returning user opens a packaged app cold and sees the Desk's opening brief,
without asking, clicking a navigation item, or calling a bridge method to
trigger it. The brief identifies changes and what matters in a real CSV
workbook, and preserves the inbox section. Only a packaged E2E can establish
the complete chain: packaged renderer mount -> real preload `getBrief()` ->
real `brief:get` IPC -> main composer -> workbook reader and SQLite snapshots
-> IPC response -> rendered UI. Unit tests of the composer and simulated
renderer calls cannot establish this chain or startup behaviour.

The CI **stub is the input data**, not a handler: the existing inline synthetic
CSV V1/V2 in `e2e/brief.spec.ts` is written to a disposable profile's default
data folder, with its real, disposable SQLite database. Main, preload, IPC,
reader, composer, inbox and renderer are unmodified. No provider, model client,
response, bridge or endpoint is mocked; no model is called. This proves the
wiring and the stated data, not model quality or a real provider integration.
Do not commit another golden or sample data file (D59b, D64).

The issue title mentions a recorded real-endpoint run, but the #38 scope
decision assigns that **parent #6** criterion outside this child: there is no
brief endpoint to run today. #38 neither records nor claims that evidence;
no artifact location or provider protocol is specified here. The owner is
considering whether #39's genuinely model-backed ask run satisfies the parent
or whether a model-backed brief needs a separate ticket. That decision must not
block the fixture-workbook #38 proof.

## Setup and launch sequence

Extend the existing single packaged case in `e2e/brief.spec.ts`, not a parallel
renderer mock suite. Use `makeUserDataDir()` and `packagedExecutablePath()`;
launch with `--user-data-dir=<temp>`, and remove the directory in `finally`.
Explicitly remove inherited `NEXUUS_DATA_DIR` from the child environment so
neither the database nor workbook can escape to a developer's real data.
The app creates `<temp>/data/nexuus.db`; the data source defaults to that
same directory. Set up the key once on Arrival using the existing dummy key;
close the app before writing files or touching the database. Later launches
reuse that profile and require no interaction. Fixture modifications below are
test setup between closed app processes, never a user action in the Desk.

Use the existing `WORKBOOK_V1` and `WORKBOOK_V2`: V1 has `inv-a`/Keep row,
`inv-b`/Edit row, `inv-c`/Gone row; V2 retains inv-a, changes inv-b from 100 to
250 cents, removes inv-c and adds inv-d/New row at 1250 cents. All timestamps
and bytes are fixed as in the existing spec. Define the following sequence in a
small table of expected states/assertions where practical; launch separately
and close each app before the next preparation. Preserve the seeded inbox.

| Launch | Preparation | Required observable result and regression pinned |
| --- | --- | --- |
| 1 | Fresh profile, no workbook; complete Arrival once | Desk heading, first-look/missing guidance with expected `workbook.csv` path and CSV header; inbox still visible. This setup launch is not the unasked returning-user proof. |
| 2 | Write V1 | Cold Desk with **no-baseline** / `First look`, not a fabricated change; real read records the first snapshot. |
| 3 | Leave V1 unchanged | Cold Desk, **empty/uncovered**: `Nothing changed since` a baseline timestamp, not `Nothing changed in the last 24 hours`. |
| 4 | Write V2 | Cold Desk, **changes/uncovered**: `Since`, `less than 24 hours`, `1 added`, `1 changed`, `1 removed`; Edit row, New row, Gone row in that order with `+1.50`, `12.50`, `-45.50`. |
| 5 | Close app; in its DB age only the V1 snapshot as below; leave V2 | Cold Desk, **changes/covered**: `In the last 24 hours`, the same three counts and highlights. A real delta remains visible when a full window is covered. |
| 6 | Write V1 again | Cold Desk, **empty/covered**: `Nothing changed in the last 24 hours`; no changed highlights. |
| 7 | Write malformed CSV, e.g. `not,a,valid,header\n` | Cold Desk remains open and shows #37's visible, explanatory data-failure degraded state and Retry, not an empty-success brief or a crash. Repair to V1 and use Retry; verify recovery to the applicable #37/#36 success state. |

For launch 5, after launch 4 has exited, use the already-installed
`better-sqlite3` in the test process to open `<temp>/data/nexuus.db`. Check that
`workbook_snapshots` contains exactly the V1 and V2 captures, then update only
the oldest `captured_at` to `Date.now() - 48 * 60 * 60 * 1000` and close the
connection before relaunch. Keep the rows written by the real reader intact;
never insert a fake delta or change the app clock. This creates an unambiguous
covered baseline away from the 24h boundary. V1 at launch 6 equals that
baseline, so the window is empty even though V2 was captured in between.
If the snapshot count or ordering is not as expected, fail instead of masking an
unintended extra read. An additional call to `getBrief()` for inspection is
forbidden because it can record a snapshot and perturb first-look semantics.

For every cold launch 2-7, assert level-one `Desk` and no `Arrival`. For the
success states, also assert visible `Opening brief` and `Inbox` sections,
`2 unread` and a seeded title such as `Welcome to Nexuus`; check the
corresponding `data-brief-state` and pinned #36 copy, and no alert. For the
failure use the state, explanation, Retry and inbox contract actually landed by
#37, not a newly invented error name or message. The first-look/missing state
also exposes no folder picker. No manual request, navigation, prompt, or retry
precedes any cold-open assertion; the explicit recovery click is *after* the
negative assertion.

## Acceptance criteria (given / when / then)

1. **Given** a configured disposable profile and V1 with no baseline, **when**
   the packaged app is launched cold, **then** the Desk appears directly with
   the opening brief and inbox, unasked, and says this is the first look.
2. **Given** that baseline and unchanged V1, **when** reopened cold, **then**
   it shows an empty-since-baseline state without claiming a full 24 hours.
3. **Given** V2 and the recent V1 baseline, **when** reopened cold, **then** the
   brief shows all three one-count deltas, ranked highlights and the truthful
   less-than-24-hours window, with the inbox count and title.
4. **Given** the same V1 baseline aged to 48h and V2, **when** reopened cold,
   **then** the full-24h wording and the same changes appear; **given** V1 as
   current, **when** reopened, **then** the covered empty wording appears.
5. **Given** a malformed workbook, **when** reopened cold, **then** #37's
   degraded data-failure state explains the problem and offers Retry; the app
   does not crash or report empty success. **When** the workbook is repaired and
   Retry is clicked, **then** the brief recovers. #37 defines that state and
   recovery, not this spec.
6. **Given** a fresh `dist:dir`, **when** the existing packaged e2e suite runs in
   CI, **then** this case passes without a platform skip in both Linux and
   Windows jobs. The parent real-endpoint criterion is not claimed by #38.

## Determinism, seams and CI

- There is **no new production or test-only application seam**. The test uses
  Electron's existing `--user-data-dir` option, real CSV and a temporary DB;
  it does not enable an injected clock, fixture path, fake IPC or test-mode
  behaviour. This standard profile option is not a gated test-only override and
  remains available to packaged apps; it redirects the *whole* profile and
  cannot substitute an IPC result. `NEXUUS_DATA_DIR` is an existing ungated
  override too, but this test deliberately unsets it, not extends it. Do not
  copy `NEXUUS_UPDATE_FEED_URL`: despite its test precedent, it is currently
  passed in packaged runs, not a production safety gate (D18). If a new hook
  becomes unavoidable, stop for owner review; an env flag alone cannot make a
  hook unreachable from a shipped packaged binary.
- Always run `pnpm dist:dir` from the tested revision before `pnpm test:e2e`;
  stale `dist` invalidates the evidence. `playwright.config.ts` serialises
  workers and retries once in CI. Await observable states with Playwright
  assertions, not sleeps; make no latency, animation, face-motion, screenshot
  pixel or exact locale/timestamp assertions. No 24h wall-clock wait. Retain
  normal timeout failures; never skip to make a flaky case green.
- Linux needs `dbus-run-session`, `xvfb-run`, the CI-provisioned GNOME keyring
  and `XDG_CURRENT_DESKTOP=GNOME`; `linux-e2e` already provides these after
  `dist:dir`. The full run needs its existing `APPIMAGE` setup. Do not invent
  new workflow steps or dependencies for #38.

| Existing job | OS | #38 case expected | Full suite expectation at `917ab52` |
| --- | --- | --- | --- |
| `linux-e2e` | ubuntu-latest | 1 pass, 0 skip | 12 pass, 3 platform skips, 0 failures |
| `smoke` | windows-latest | 1 pass, 0 skip | 12 pass, 3 platform skips, 0 failures if OpenSSL is present; otherwise 11 pass, 4 skips |
| `check` | ubuntu-latest | not run | unit/check/build only; no packaged E2E counts |
| `package` (`.github/workflows/package.yml`) | Windows, macOS, Ubuntu | not run | builds installers, not an E2E matrix |

Counts are for the existing 15 Playwright cases, including this one, with
OpenSSL present; the three Linux skips are the Windows/macOS icon cases and
macOS-only updater-download case. Windows skips the Linux/macOS icon cases and
macOS-only updater-download case. Recount after #37 or other suite changes;
these are baseline expectations, not an instruction to discard new tests.
The existing Windows success artifact contains Arrival evidence only; #38 does
not require or claim a retained success screenshot. Failure traces/results are
retained by the existing jobs.

## Test plan, budget and non-goals

Target one modified `e2e/brief.spec.ts` case with table-driven successive
launches, not seven near-duplicate tests. Name the regression in each row as
above. Run the case against a freshly packaged build, then the full Linux and
Windows suites in their existing jobs; verify a negative control by breaking
`brief:get` wiring or the V2 fixture and checking the case fails. No new test
framework, data golden, production change or CI edit is needed. PR reporting
must list production LOC and test LOC separately (D62).

**Budget conflict, not a waiver:** estimated production LOC is **0** and test
LOC is **approximately 40-60 added lines** (including the offline baseline
aging and #37 negative/retry assertions; exact diff to be reported). A strict
2x ratio against zero permits zero added test lines, so this standalone
verification-only PR cannot honestly satisfy D62's numerical budget while
adding the missing assertions. Reuse the existing test and keep additions
minimal; seek owner approval for this explicit test-only exception before
implementation, rather than adding gratuitous product code or claiming a 0:0
ratio from net line deletions. Do not count #37's separate production LOC as
this PR's denominator.

Out of scope: model/provider calls or choice, real-endpoint recording, new IPC,
settings, migrations, fixture files or committed screenshot/golden, changes to
#37's failure semantics, detailed money ranking unit coverage, and installer
or macOS E2E CI expansion. A screenshot may be attached locally for human
inspection, but is not a golden or evidence of a real endpoint.

Owner questions: (1) approve the test-only D62 exception, or choose a different
budget rule for verification-only PRs; (2) decide parent #6's real-endpoint
evidence path (#39 ask versus a separate model-backed brief), and where its
non-golden recording should live; (3) resolve the dangling `CONTEXT.md`
reference separately. After #37 lands, confirm its data-failure/Retry contract
supports the negative case before implementing #38; do not invent it here.
