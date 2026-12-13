# Spec 42 — packaged ask, stream, sources and approval

**Reconciled contract (2026-12-08).** Stream: [spec-39](spec-39-interfaces.md) is canonical.
A1: Main logs every model call; the key, any header value and any URL credential are never stored; request and response text are stored locally, bounded.
A2: `composeBrief` is deterministic, with no model call or narrative; narrative follows #55.
A3: `inbox.mark_read` is the single local, once-executed approval action.
A4: Conversation is window-lifetime memory only, with no history migration.

Issue #42, statement 3. This is a pre-implementation contract, not a claim that
#39–#41 already implement the contracts below. The assumptions are reconciled
with those specs before a verifier writes tests or a builder starts. `CONTEXT.md` is
not present at base `917ab52`; the engagement system map and current files were
read instead. The map's Windows-only CI statement is stale: #117 added Linux.

## The proof

In one packaged `_electron` story a person enters a question in the one ask
box, sees an answer grow before it finishes, sees the source names, and sees a
proposed action in a card. Nothing runs before explicit approval. Approving
runs the proposed action exactly once; a separate proposal can be dismissed
without a call. Plain answers have no card, and a stream error preserves and
marks its partial answer incomplete. All data are synthetic.

A renderer test with a fake `window.desk` cannot prove the packaged executable,
main-process stream and action wiring, isolated preload, IPC subscriptions and
real Chromium DOM work together. This test does; it deliberately replaces only
the model and action executor at their main-process boundaries, not the UI,
preload or IPC path. It does not prove a real model or external action works.

## Assumptions about #39: ask and stream

- The only ask input is `getByRole('textbox', { name: 'Ask a question' })` (the
  shipped `AskView` labels its `<input>` `Ask a question`), submitted by
  `getByRole('button', { name: 'Ask' })`; use an exact name, because the cancel
  control is labelled `Cancel answer to <question>`. The conversation is
  `getByRole('region', { name: 'Conversation' })`.
- There is no `data-message-role` and no `data-answer-text`. Each submitted turn
  renders a container `<div>` holding the user's question as a plain `<p>`
  followed by the answer element, which carries `data-answer-state`. Select a
  turn's answer as the last `[data-answer-state]` inside the region and assert
  the question paragraph precedes it in document order
  (`compareDocumentPosition`), exactly as `ask-view.test.tsx` does. #42 must not
  add `data-message-role` or `data-answer-text` for selector convenience (D80).
- The answer element has
  `data-answer-state="streaming"|"complete"|"failed"|"cancelled"`, its text
  accumulates in place, and an error carries `data-error-code` on that same
  element. This fixture uses the typed `MODEL_PROVIDER_ERROR`; partial text
  remains after the failure.
- `ask:start` and `ask:cancel` invoke with `requestId`; `ask:event` sends only
  to the originating webContents. Contiguous `seq` starts at 0; `chunk` appends
  text and exactly one `end` has reason `complete`, `error`, or `cancelled`.
  Nothing follows end, and missing end is failure. Assert the state attribute,
  not completion inferred from text.

## Assumptions about #40: sources

- #40 owns its own DOM and nothing ships yet: there is no `data-answer-sources`
  attribute, and #42 must not introduce one for selector convenience (D80).
  `spec-40` mandates a plain `Sources` heading plus a semantic unordered list,
  one `li` per name in event order, so the story locates that heading and list
  inside the current turn's answer element.
- Ordered `sources: { name }[]` arrive only on the complete end, deduplicated by
  main by identity, not on chunks or a separate event. Error/cancelled ends make
  no source claim. Names are asserted as visible text, including names
  containing markup-like characters, and never as HTML.
- Do not assert source names at all until #40 has merged **and** this section has
  been re-reconciled from the merged code (D80); the test asserts the product,
  not a spec written before the product existed.

## Assumptions about #41: approval

- Independent `action:proposed` events carry a proposal UUID and
  `inbox.mark_read` with `{ itemId }`. They are published only **after** the
  ask's terminal `end`, and proposals are session-only in memory (D79). No
  `[data-approval-card]` attribute ships yet: re-reconcile the card's real
  selectors and labels from the merged #41 code before writing the story, and do
  not assert a card until #41 merges (D80). The card displays
  `Mark inbox item as read`, `Approve` and `Dismiss`; no action runs on
  receipt/render. Plain answers have no card.
- `action:approve` and `action:dismiss` invoke with `{ proposalId }` only - no
  requestId and no params, so the renderer cannot name a window or mutate the
  payload. Main verifies the sender, the stored payload and the lifecycle, and
  approval additionally goes through the injectable `confirm` seam (D79):
  production defaults to `dialog.showMessageBox`, and the packaged run overrides
  it through `NEXUUS_E2E_AUTO_CONFIRM`, read once at startup. The test-build-only
  `confirm(proposalId)` control below drives that same seam. A resolved card has
  no actionable buttons. #41 owns real SQLite execution and the confirmation
  security coverage.

## Test-only seam and fixture protocol

Build **two distinct packaged binaries** from the same revision. The normal
`dist:dir` production build has the test implementation and test-control
registration compiled out by a build-time constant fixed false by default; no
runtime flag, environment variable, profile, or `app.isPackaged` check alone
can change it. A separate CI-only `dist:dir` build sets the build-time constant
true via build-time `NEXUUS_BUILD_E2E_STATEMENT_3=1` and writes to an isolated
output directory; it is never an installer,
release artifact or substitute for the normal package. `app.isPackaged` is true
for both, so `!app.isPackaged` by itself cannot implement this test. #59's
`NEXUUS_UPDATE_FEED_URL` demonstrates why an environment-only override is not
a security boundary: at this base `src/main/index.ts` passes it to the updater
in packaged runs; D18 calls for gating it later. Do not copy that exposure.

In the test build only, a test launch argument `--nexuus-e2e-statement-3`
selects an injected deterministic model stream and recording executor in main,
before the normal model client is constructed. Missing argument selects the
normal path. The injected provider emits from main memory and the recording
executor executes nothing external, so no egress is attempted; that fact is
proven by the ledger, never by a network observer (D76). Failure to initialize
the seam fails closed, never falls back to the real model. Use a disposable
profile and a test-build-only injected no-op ledger writer for the fake provider;
assert the `model_calls` table stays empty (D72 name) and remove the profile at
teardown. Never write fake rows that #55 could show as real calls; production's
real main ask service still logs every actual model call. The fake key at
Arrival is synthetic; no credentials or network service are needed.

The test controls the fixture **only from Playwright's main-process
`electronApp.evaluate`**, not through a renderer-exposed API, HTTP, sockets,
filesystem polling, or new production IPC. Proposed test-build-only global:

```ts
interface Statement3Control {
  version: 1
  enqueue(scenario: 'action' | 'plain' | 'error'): void
  release(turn: number): void
  confirm(proposalId: string): void // test-build-only override of the D79 confirm seam
  snapshot(): { started: number; waiting: number | null; confirming: string | null; calls: readonly string[] }
}
// globalThis.__statement3E2E: Statement3Control, only with the test build + arg
```

`enqueue` queues exactly one scenario for the next UI-submitted question;
`started` is the monotonically increasing 1-based turn number. Reject empty
queue, duplicate release, release of the wrong turn, and concurrent turns;
never silently choose a scenario. On each turn emit chunk `"First part. "`, set
`waiting` to that turn, and await `release(turn)`. The test polls `waiting`
and asserts the first chunk is visible **and** the second absent while the
producer is held; only then releases it. For `action`, emit chunk `"Second
part."` followed by a valid trailing #41 proposal block for seeded unread
item `welcome`; the recording executor does not mark it read.
Main creates a distinct UUID proposal and sends `action:proposed` independently;
the complete end carries `sources: [{ name: "Ledger <img src=x onerror=alert(1)>" }]`
from a synthetic consumed input identity in main. For `plain`, emit the second
chunk and the same complete-end sources without a proposal. For `error`, emit
an `end` with `MODEL_PROVIDER_ERROR` after the first chunk, without second chunk
or proposal. Test-build `confirm(id)` supplies the injected `confirm` seam's
approval result (D79) only for a matching in-flight approval; it is not a
renderer API.
The recording executor records the UUID once and returns success without an
external side effect or SQLite update; #41 tests the real update and receipt.
`snapshot` returns copies. Teardown rejects/releases pending work and closes the
app/profile.

The runner checks `version === 1` immediately after launch; absent or wrong is
a hard failure with `statement 3 test seam missing`, never `skip`. Polls and
locator assertions use bounded waits (15 s maximum each, suite test timeout
120 s); the handshake, not elapsed time, demonstrates streaming. No
`waitForTimeout`, arbitrary sleeps, timing thresholds, screenshot comparison,
localhost server, live model or live network call is permitted. A loopback
OpenAI-compatible SSE stub is network activity, so any variant that uses one
must claim what the ledger shows (bytes and outcome rows), never "no network"
(D76, D80).

## One story: precise procedure and assertions

One Playwright test, one test-build app launch and fresh isolated user data;
enter Arrival with a fake key as in `e2e/arrival.spec.ts`. Before this launch,
verify the separate **normal** packaged build: launch it with the test argument
and the runtime override `NEXUUS_BUILD_E2E_STATEMENT_3=1`; assert `app.isPackaged`
and that the main-process control global is absent. Also inspect the normal
packaged main bundle/build manifest for absence of the test implementation and
control registration (not just an inactive UI), and verify the build-time flag
is false in its build configuration. A negative control using the test package
must find the versioned global. No production ask is made with a fake key, so
this safety check never triggers a real model. The production package and test
package paths must be explicit and distinct, never selected by the first
`dist/*` match; fail on missing or identical paths. This is a packaged-production
inertness proof for the specified build mechanism, not a proof against a
maliciously rebuilt binary.

In the test app, submit through the single box each time; scope assertions to
the current turn, keeping previous turns in the conversation. The source-list and
approval-card assertions below are provisional until #40 and #41 merge (D80);
the message-order, streaming, terminal-state and error steps are assertable
against the shipped `AskView` today:

1. Queue `action`, ask a synthetic question and assert its user message precedes
   its assistant. While `waiting === 1`, assert `streaming`, exact first text,
   no second text, no card and `calls: []`. Release; assert `complete`, answer
   text contains `First part. Second part.` (the trailing proposal block may
   also be visible), and exactly the source name above as visible list text.
   Assert no `img` or `script` descendants in the source list. Assert the
   proposal card and label appear and `calls` remains empty. Capture its UUID
   as `id1`, click Approve and explicitly `confirm(id1)` only after the
   confirmation is pending (`confirming === id1`); poll for exactly `[id1]`,
   then assert controls are not actionable. If a control remains,
   try it again and still require exactly one call; an enabled duplicate action
   is a failure, not an excuse to omit the at-most-once check.
2. Queue a second `action` and submit the same question; release after its
   held first chunk. Assert a new UUID card distinct from `id1`, `calls` still
   exactly `[id1]`, dismiss it, assert resolved controls and unchanged calls.
   A terminal resolved state/ack is required before the no-call assertion, so
   this is not an arbitrary instantaneous absence check.
3. Queue `plain`, submit and release; after `complete` assert the full text and
   named source, no card in **that answer**, and unchanged calls. The terminal
   state makes the absence assertion meaningful.
4. Queue `error`, submit and release; assert `failed`, the exact preserved
   first chunk, visible typed `MODEL_PROVIDER_ERROR`, no second chunk or card, and
   unchanged calls. Do not expect `complete` or a successful empty answer.

These checks are #42's cross-process regressions; #39–#41 retain ownership of
exhaustive input, chunk ordering, typed error, escaping, action and IPC unit/
renderer tests. Do not reproduce their combinatorial matrices here. The test
also writes and attaches `statement-3-intermediate.png` (held first chunk),
`statement-3-final.png` (completed answer and card before approval), and
`statement-3.json` to `testInfo.outputPath`, like arrival evidence. The JSON
records schema version, app/Electron version, platform, each named assertion's
observed state and pass/fail, turn/proposal ids and call counts, no key, paths
or customer data. Write partial assertion evidence in `finally` on failure;
attach what exists. These are run artifacts, never committed fixtures or
compared against goldens (D59b).

## Given / when / then acceptance criteria

- **Given** the test package and synthetic profile, **when** a person submits
  one question in the single ask box, **then** the question and assistant are
  in order and the first chunk is visibly rendered while the second is held.
- **Given** that held stream, **when** released, **then** the final answer is
  complete, its source name is visible as literal text, no injected markup is
  created, and the action appears as a labeled approval card.
- **Given** an unapproved proposal, **when** it is displayed, **then** the
  executor has no calls; **when** approved and confirmed, **then** its id is
  recorded exactly once and the card cannot trigger another execution.
- **Given** another proposal, **when** dismissed and resolution acknowledged,
  **then** it makes no executor call; **given** a plain completed answer,
  **then** that answer has no card and makes no call.
- **Given** the error scenario after its first chunk, **when** it terminates,
  **then** partial text remains marked incomplete with a typed visible error,
  no second chunk/card appears and no action runs.
- **Given** the normal packaged build, **when** test args and runtime overrides
  are attempted, **then** no test control or compiled stub exists. **Given**
  the test build with its test arg, **when** the control is missing/wrong,
  **then** the test fails explicitly rather than skipping or contacting a model.
- **Given** a successful story, **when** CI finishes, **then** the two
  screenshots and JSON assertion log are retained as run artifacts. On failure
  retain available evidence, traces and diagnostics; no committed goldens.

## CI and budget (implementation proposal, not current workflow)

`playwright.config.ts` matches all `*.spec.ts`, one worker, CI retry 1. Keep the
normal `pnpm dist:dir` for existing specs. In `linux-e2e` and Windows `smoke`,
add the separate test package build and pass explicit absolute paths for both
packages to #42's spec; keep the #117 Xvfb/DBus/keyring setup on Linux. Ensure
that building the test package cannot overwrite the production build or the
`out/` inputs used by other specs; restore/rebuild normal outputs if needed.
Upload statement-3 evidence on success as well as `test-results/` on failure in
both jobs (today only Windows arrival evidence is uploaded on success). Do not
put the test package into package artifacts.

| Job / platform | #42 expected, per CI run | Meaning |
| --- | --- | --- |
| `check` / Linux | 0 run, 0 skipped | `pnpm check`, harness diff and build; no Playwright |
| `linux-e2e` / Linux | 1 passed, 0 skipped | packaged story and production guard |
| `smoke` / Windows | 1 passed, 0 skipped | same story and production guard |
| `package` / Windows, macOS, Linux | 0 run, 0 skipped on each | installer builds/artifacts only, no e2e |
| local macOS | 1 passed, 0 skipped | supported when both packages built; not a CI gate |

Counts are **incremental #42 test cases**, not totals for the existing suite;
CI retries do not turn failures into skips. A missing seam/package must make
both CI jobs red, including after retry. Measure added wall-clock for the
entire added test-build + #42 execution + evidence upload against the same
Linux job on the same runner class, target under ~2 minutes (#117 precedent);
record baseline and changed job/step durations in the PR. If over budget,
report and seek an owner decision rather than silently removing assertions.

D62 budget is measured in the implementation PR: report added/removed
production LOC and test LOC separately, including verifier/review tests; test
LOC <= roughly 2x production LOC. Planning target: ~120 production lines for
the gated seam/build integration, ~200–240 test lines for the one story and
production guard; CI YAML and documentation are reported separately, not used
to inflate production LOC. These are estimates, not permission to pad product
code: if actual production LOC is smaller, trim duplicated tests or ask the
owner before exceeding 2x. Negative controls must demonstrate the handshake,
production gate, escaped source, pre-approval count and missing-seam failures
actually bite; use temporary local mutations, never committed tests/fixtures.
No new dependencies, goldens or screenshot fixtures.

## Deliberately not asserted / out of scope

No real provider, external action, persistence across restarts, multiple action
types, exhaustive security/IPC validation, layout/pixel parity, animation,
latency or token cadence, general network policy, OS installer/signing, or
macOS CI job. #39–#41 own their detailed feature tests and semantics; #42 proves
only the one packaged integration story and its named negative variants.
Runtime screenshot artifacts are evidence, not baseline fixtures.

## Open questions for owner / orchestrator

1. Confirm the remaining proposed DOM selectors and the test-build-only
   confirmation control before implementation; #39–#41 own the reconciled
   contracts.
2. Approve a separately compiled, non-distributed test package and the proposed
   main-only control surface; decide the build command/output paths without
   affecting production packaging. Is a production bundle exclusion check plus
   attempted runtime override sufficient for the release security gate?
3. Confirm the roughly 2-minute Linux incremental wall-clock target includes
   the additional package build and artifact upload, and decide what to cut or
   separately gate if measured CI cost or D62 test/production ratio exceeds it.
4. Confirm both Linux and Windows should retain successful statement-3 evidence
   and that local-only macOS coverage is sufficient until a macOS e2e job exists.
