# Spec 37 - visible failure and retry for the opening brief

**Reconciled contract (2026-12-08).** Stream: [spec-39](spec-39-interfaces.md) is canonical.
A1: Main logs every model call; the key, any header value and any URL credential are never stored; request and response text are stored locally, bounded.
A2: `composeBrief` is deterministic, with no model call or narrative; narrative follows #55.
A3: `inbox.mark_read` is the single local, once-executed approval action.
A4: Conversation is window-lifetime memory only, with no history migration.

Issue #37, based on main `917ab52`; extends `spec-36-interfaces.md`. D34 and
D43 govern the face; D59-D65 govern scope and test cost. This is a builder and
verifier contract, not an implementation. `CONTEXT.md` is absent at this base.
The actual Desk file is `src/renderer/src/desk-view.tsx` (not `views/desk-view.tsx`).

## Meaning and boundaries

- **Degraded** is a returned brief with an actionable workbook problem: an
  `invalid` workbook, a `file_missing` workbook, or `no_data_source`. The
  workbook portion is unavailable, not a claim about overall Desk health. The
  inbox from that same successful brief remains usable. A missing file may be
  normal first setup; show first-look instructions, not an alarm. There is no
  signal to distinguish a newly missing file from one removed since last read.
- **Empty** is a valid first snapshot (`no-baseline`), or `ok` with zero change
  counts. It is not a failure and has no retry. An empty inbox is `0 unread`;
  it is independent of workbook state.
- **Error** means the whole `getBrief` call failed, either a typed error
  envelope or a thrown/rejected bridge call. No current inbox result can be
  claimed; show a plain explanation and retry, not stale content. A data problem
  that escapes the main handler, including an unexpected filesystem or database
  exception, is this whole-call error, not an invented workbook diagnosis.
- Model failure is not currently a real brief path: `composeBrief` and
  `readBrief` are deterministic, with no model call or model-written narrative.
  #37 covers data failures and whole-call failures only; no network or ledger
  bypass. If a future brief returns a typed model error, the same whole-call
  error UI handles it without displaying the code or provider message. This
  proves envelope handling, not a real model integration.

The shell's existing `Ready` badge is not a health signal and is unchanged;
this spec makes no health claim about it. #113 is paused. No face module, face
preset, mood, store, or wait-hook change is in scope (D59).

## State matrix and accessible announcement

`data-brief-state` values stay as in #36, including `first-look-missing` for
both missing reasons. Counts, highlights, timestamp formatting and inbox copy
continue to follow #36. The first-look branch must retain `expectedPath` and
`id,text,amount_cents,updated_at`, including for `no_data_source`, for the
existing contract. In that latter branch the path is only an expected location,
not proof that a folder is configured. The inbox column below means count and
up to three items supplied in this *same* successful response.

| Request / workbook result | Desk | Face for this request | Retry | Announcement on transition |
| --- | --- | --- | --- | --- |
| Pending (initial or retry) | Loading, no previous brief | Idle before 100 ms; then working, `Reading your desk` | No, while pending | Polite: `Loading opening brief…` |
| Error envelope, any code | Whole-call error; no inbox claimed | Quiet release; idle | Yes | Assertive error copy |
| Call throws/rejects | Same whole-call error | Quiet release; idle | Yes | Assertive error copy |
| `missing` / `file_missing` | First-look instructions and expected path; inbox | Successful call: normal done after a lit wait, then idle | Yes | Polite: `Workbook not found. Add it and try again.` |
| `missing` / `no_data_source` | No data folder available; expected location and header; inbox | Successful call: normal done after a lit wait, then idle | Yes | Polite: `No data folder is available. Check it and try again.` |
| `invalid` | Workbook could not be read; repair guidance; inbox | Successful call: normal done after a lit wait, then idle | Yes | Polite: `The workbook could not be read. Check it and try again.` |
| `no-baseline` | First look; snapshot recorded; inbox | Successful call: normal done after a lit wait, then idle | No | Polite: `First look: workbook snapshot recorded.` |
| `ok-empty-covered` | Nothing changed in last 24 hours; inbox | Successful call: normal done after a lit wait, then idle | No | Polite: `Nothing changed in the last 24 hours.` |
| `ok-empty-uncovered` | Nothing changed since baseline timestamp; inbox | Successful call: normal done after a lit wait, then idle | No | Polite: `Nothing changed since {timestamp}.` |
| `ok-changes-covered` | 24-hour counts and highlights; inbox | Successful call: normal done after a lit wait, then idle | No | Polite: `Opening brief loaded with workbook changes.` |
| `ok-changes-uncovered` | Baseline timestamp, less-than-24-hour counts and highlights; inbox | Successful call: normal done after a lit wait, then idle | No | Polite: `Opening brief loaded with workbook changes.` |

Face entries describe only this wait: another independent activity may own the
face. D34: never infer `blocked` at rest from a brief result. D43: an actual
failed call releases quietly, without `done` or `blocked`. A returned invalid
or missing section is still a *successful call*, so the existing wait may flash
`done`; do not change that behavior under the no-face-work rule. A wait shorter
than the gate does not light or flash. No new face tests are needed; retain the
existing wait/quiet tests.

For announcements, keep one mounted, initially empty `role="status"`
(`aria-live="polite"`, atomic) in the Opening brief section; update its text on
loading and each successful result as in the table. It may be visually hidden
except for loading; avoid speaking duplicate visible copy via a second live
region. Render the visible whole-call error as `role="alert"` with the error
copy below; clear the polite status text on error so the error is announced once.
Do not use `role="alert"` for missing or invalid (fresh-profile compatibility).
The status region stays mounted across transitions; the alert is removed on
retry. Normal document content remains readable, including the inbox. Automated
checks assert roles and live-region text, not that a particular screen reader
actually speaks it.

## Contract and wiring

No new IPC channel, shared schema field, settings key, persistence, dependency,
health abstraction or fixture. `brief:get`, its strict empty request, existing
`Brief` four-way workbook union and `IpcResult<Brief>` remain unchanged. The
existing main handler validates the response and `guardIpcHandler` maps an
unexpected throw to `INTERNAL`; the renderer handles both an error envelope and
a rejected call. Keep `data-error-code` on the error root for existing diagnostic
tests, but never render the code or `error.message` to the user: the latter is
not guaranteed safe or useful. Retain the existing code internally, including
`INTERNAL` for rejection. Do not refactor `use-ipc-result.ts`, whose other
consumers have their own contract; Desk already owns its request and retry.

`captureWorkbook` and `composeBrief` already map `no_data_source` and
`file_missing` to `missing`, and `invalid_csv` and `file_too_large` to `invalid`.
#123's 20 MiB check is in main: `file_too_large` maps to brief `invalid`
(and to `WORKBOOK_INVALID` on the direct workbook IPC error path). `invalid`
does not distinguish a large file from malformed CSV; the UI must not claim to. A file
removed between `statSync` and `readFileSync` is `file_missing`. For a real
fresh profile, `dataSource.get()` supplies the default folder, so
`no_data_source` is not normally reached by current `readBrief` wiring; keep
the shared variant and test it by injection, not a fabricated production path.

Retry is a native `Retry` button inside the Opening brief, adjacent to the
workbook explanation for missing/invalid, or adjacent to the whole-call error.
It starts exactly one new `window.desk.getBrief()` per activation, immediately
shows loading, hides the old result and prevents repeated activation until it
settles. It never changes the folder, opens a picker or retries automatically.
Every result, including rejection, must be ignored if superseded or unmounted.
StrictMode may issue one or two initial calls; only the latest active request
can update Desk or its announcement. A retry's result wins over a late initial
response. Do not add a single-caller request abstraction (D64).

## User copy

Pinned copy below is visible; announcements use the matrix. Preserve #36's
state attributes and other pinned phrases. `expectedPath` is supplied by the
brief, not a hard-coded machine path.

- Loading: `Loading opening brief…`
- Whole-call error, for *all* envelope codes and thrown calls: `The opening brief
  could not be loaded. Please try again.` Button: `Retry`.
- `file_missing`: `First look: workbook not found. Add a workbook at
  {expectedPath} with header id,text,amount_cents,updated_at, then try again.`
- `no_data_source`: `First look: no data folder is available. Check your data
  folder, then try again. Expected location: {expectedPath}. Workbook header:
  id,text,amount_cents,updated_at.` No folder-changing control is added here.
- `invalid`: `The workbook could not be read. Check the file size and format,
  including the header id,text,amount_cents,updated_at, then try again.` This
  covers both malformed and over-size files without asserting either cause.
- `no-baseline`: `First look: workbook snapshot recorded.`
- `ok-empty-covered`: `Nothing changed in the last 24 hours`;
  `ok-empty-uncovered`: `Nothing changed since {timestamp}`.
- `ok-changes-covered`: `In the last 24 hours: {added} added, {changed} changed,
  {removed} removed`; uncovered: `Since {timestamp} (less than 24 hours):`
  followed by the same counts. Keep existing highlight formatting and order.

> **#203 supersedes the path/header copy above.** `file_missing`,
> `no_data_source` and `invalid` no longer print `{expectedPath}` or
> `id,text,amount_cents,updated_at`; they say plainly that no workbook is there
> yet (or that it could not be read) and what to do next. The state attributes
> and the announcements are unchanged.

Do not show error codes, `IPC`, exception messages or stack traces in user copy.
Paths and workbook headers are intentional actionable data, not error details.

## Acceptance criteria (given / when / then)

1. **Rejected bridge vs error envelope:** Given either a rejection with a secret
   exception string or an `{ok:false}` envelope with any code/message, when the
   request settles, then show the same whole-call error and Retry; expose neither
   message, code nor stack as visible text, and announce the error once. Retain
   `data-error-code` for diagnostics; rejection uses `INTERNAL`.
2. **Model error envelope:** Given a synthetic `MODEL_TIMEOUT` error envelope,
   when Desk receives it, then it behaves exactly like criterion 1. This is not
   evidence of an actual model call or of model failure recovery.
3. **Disappearing workbook:** Given a workbook successfully read previously,
   when it is removed before the next read (including between stat and read),
   then the result is `missing/file_missing`, Desk shows first-look recovery and
   Retry plus the current inbox, not old changes or a whole-call error.
4. **Over-size CSV:** Given a CSV larger than the #123 20 MiB ceiling, when read,
   then main produces `file_too_large`, composition yields `invalid`, and Desk
   shows the generic invalid guidance and Retry with the current inbox; it must
   not claim the exact cause. Existing #123 tests cover the actual cap.
5. **Invalid CSV:** Given an `invalid_csv` read, when composed and shown, then
   the same invalid guidance, inbox and retry are available; no alert role.
6. **Missing source:** Given the injectable `no_data_source` code, when composed
   and shown, then Desk says no data folder is available, retains the expected
   location/header and current inbox, and offers Retry without a folder picker.
7. **First setup vs empty:** Given `file_missing` on first look, when loaded,
   then show first-look recovery without an alert; given `no-baseline` or an
   `ok` result with zero counts, then show the truthful first-look/window copy
   without Retry or a failure announcement.
8. **Retry succeeds:** Given a missing, invalid or whole-call error, when Retry
   is activated and the new response succeeds, then show loading while pending,
   make one fresh call, replace the old state with the new result and announce
   it; if the new workbook is still degraded, retain its Retry.
9. **Retry fails again:** Given a failed attempt, when Retry itself returns an
   error or rejects, then show the whole-call error again with a usable Retry,
   no stale inbox, and no automatic further request.
10. **Late response / StrictMode:** Given an initial request superseded by a
    second StrictMode request that fails, when Retry settles and the first
    request subsequently settles or rejects, then it cannot overwrite the
    retry result or announcement. Likewise ignore results after unmount.
11. **Face on failure:** Given a brief wait that lights the face, when the call
    fails by envelope or rejection, then it releases quietly with neither done
    nor blocked; retry starts a fresh wait. Given a successful degraded section,
    retain the existing success wait behavior. Never assert global face idle
    when an unrelated activity is active.
12. **Accessible controls and state:** Given each transition in the matrix,
    when its state renders, then its listed announcement is exposed by the
    specified live region, its Retry is keyboard-operable by native button
    semantics, and the current successful brief's inbox stays accessible.

## Test plan and budget

Target **production 45-75 changed lines**, **tests 70-150 changed lines**;
actual test lines including verifier edits/review additions must be at most 2x
actual production lines (D62). Report both numbers separately in the eventual
PR, counting added plus deleted lines from the implementation base. These are
estimates, not permission to pad product code; if the ratio cannot be met, stop
and ask the lead to cut coverage or scope rather than weaken a regression.
Run the full `pnpm check` and existing tests; verifier writes the new tests first.

Use shared inline values and deferred promises, **`it.each`**, not a separate
`it` per case. Planned **12 rows total** across compact tables; each row's name
includes its regression. Tests should exercise the real Desk and existing main
mapping as appropriate, not duplicate #36's entire state suite:

| # | Row / regression pinned |
| --- | --- |
| 1 | Rejected call: exception leak or no Retry. |
| 2 | Error envelope: unsafe message/code leak or no Retry; use a model code. |
| 3 | First-look missing file: actionable empty setup mistaken for an alert. |
| 4 | Previously readable file disappears, including stat/read race: stale changes or whole-call error. |
| 5 | Missing source injection: incorrect source claim or missing Retry. |
| 6 | Invalid CSV: lost inbox or no actionable recovery. |
| 7 | Over-size CSV: `file_too_large` stops mapping to `invalid` or copy asserts the cause. |
| 8 | No baseline: first snapshot misreported as a failure. |
| 9 | Valid zero changes: empty result misreported as failure or retryable. |
| 10 | Retry succeeds: no new call, stale UI or missing success announcement. |
| 11 | Retry fails again: Retry disappears, stale inbox shown, or auto-retry. |
| 12 | StrictMode stale initial response after retry: overwrites newer result/announcement (also check unmount). |

Rows 4, 6 and 7 combine existing service/composer behavior with renderer
assertions using inline setup; reuse #123's cap and removed-file tests rather than
add a large file fixture. For the stat/read race inject an ENOENT at the read
after a successful stat; #123's removed-file test alone does not cover that race. Rows 1-2 and 10-11 cover announcement and retry placement; rows
3-9 check inbox and no alert where applicable. Existing #36 tests already cover
all four `ok` window/count combinations, monetary formatting, and inbox; existing
#106 face tests cover the 100 ms gate, quiet failure and retry. Do not add new
face, real-model, network, packaged E2E, screen-reader automation, parity,
golden or fixture tests here. A verifier may amend only assertions intentionally
superseded by this spec, retaining their regression checks: in
`desk-view.test.tsx` the old assertion that no status exists after loading, and
in `desk-view.face.test.tsx` the two assertions expecting raw error messages.
The latter still assert an alert and the full existing face behavior; all other
protected tests remain intact. This is a copy/live-region contract change, not
permission for the builder to edit tests.

## Out of scope and owner questions

- #113: health signal and blocked face at rest; paused. #61: update states.
  #109: shell tokens. No face work or new goldens (D59/D64).
- #38 owns statement-2 E2E proof. #37 does not add the model narrative or a
  model/ledger integration; D20's future model wording does not make one exist.
- A separate follow-up ticket after #55 owns the model-written narrative;
  parent #6's real-endpoint evidence path remains an owner decision.
- Owner decision: should a later product change distinguish an over-size file
  from other invalid files in the UI? This spec intentionally cannot do so with
  the existing union. Neither answer blocks this deterministic #37 contract.
