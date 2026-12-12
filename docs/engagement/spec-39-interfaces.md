# Spec 39 — ask box and streamed answer

**Reconciled contract (2026-12-08).** This spec is canonical for the stream.
A1: Main logs every model call; the key, any header value and any URL credential are never stored; request and response text are stored locally, bounded.
A2: `composeBrief` is deterministic, with no model call or narrative; narrative follows #55.
A3: `inbox.mark_read` is the single local, once-executed approval action.
A4: Conversation is window-lifetime memory only, with no history migration.

Status: proposed, pending owner answers below. Issue #39 requires a single ask
box, an answer visible before it finishes, ordered question/answer pairs, and a
typed conversational error. #6 is the issue's prerequisite. This spec pins the
IPC boundary before RED tests; it adds no implementation. D59–D65 apply.
`CONTEXT.md` is absent at base `917ab52`; no domain assumptions are inferred
from it. The system map's model-client entry was checked against source.

## Existing model and scope

`src/main/model/model-client.ts` already implements a **one-shot**
OpenAI-compatible `chat`, using the existing base URL/model/key, `fetch`, typed
`ModelError`, and a 30 s timeout. It does not stream. Keep the `model:chat` and
`chatWithModel` wire contracts unchanged; add the required main-side ledger
instrumentation to their real calls too. A one-shot reply split after it
arrives is not streaming. Extend the existing main-side client with the seam
below, using the existing configuration, not a new provider or dependency.
No provider, API key, model, or endpoint is sent from the renderer. Main owns
networking and secrets. A deterministic injected stream stub is allowed for
alpha development/tests, but a stub alone does not satisfy the production ask
criterion; an unavailable real stream must produce a typed error, not pretend
that a canned answer is the agent's answer.

## Wire contract

Add constants to `src/shared/ipc-channels.ts`:

| Constant | Channel | Direction |
| --- | --- | --- |
| `askStart` | `ask:start` | renderer invoke → main |
| `askCancel` | `ask:cancel` | renderer invoke → main |
| `askEvent` | `ask:event` | main → originating renderer `webContents.send` |

Define strict Zod schemas and inferred types in the shared contract (or a
focused shared ask module); only export schemas/types actually used outside
that file (D64). These are the exact structural shapes:

```ts
type AskRequest = { requestId: string; question: string }
type AskCancelRequest = { requestId: string }
type AskEvent =
  | { requestId: string; seq: number; type: 'chunk'; text: string }
  | { requestId: string; seq: number; type: 'end'; reason: 'complete'; sources: { name: string }[] }
  | { requestId: string; seq: number; type: 'end'; reason: 'cancelled' }
  | { requestId: string; seq: number; type: 'end'; reason: 'error'; error: IpcError }
type AskStartResult = IpcResult<{ requestId: string }>
type AskCancelResult = IpcResult<{ requestId: string; cancelled: boolean }>
```

`requestId` is a UUID generated once per submission with
`crypto.randomUUID()`, unique for the renderer lifetime; validate UUID syntax.
`question` uses the existing `modelChatRequestSchema` rules (trim, 1–32*1024
characters); no arbitrary minimum word count. Unknown keys are rejected.
`seq` is a nonnegative safe integer, starting at 0 and increasing by exactly
one per event, including the end. A chunk is a nonempty text delta, never a
replacement; concatenation in sequence order is the answer. An end has no
text: its `reason` is exactly one of `complete`, `error`, `cancelled`; only
`error` carries the existing typed `{code, message}`. #40 extends only the
`complete` variant with required ordered `sources: { name }[]`, deduplicated
in main by source identity, display names only, never paths; `[]` means none.
Error/cancelled ends have no sources. An end is the **only** completion marker.
Each accepted request gets exactly one end and no subsequent event while its
originating document remains live; a missing end is failure, never success. Validate outgoing events too; malformed provider data becomes a sanitized
`MODEL_INVALID_RESPONSE` end. No stack, token, raw provider response or secret
crosses IPC. Existing `MODEL_*` codes map from `ModelErrorKind` as in
`ipc.ts`; unexpected exceptions become `INTERNAL` with the existing generic
message.

`ask:start` checks the sender first using the existing navigation-target guard,
then validates the payload and checks id uniqueness; failed admission returns
the normal error envelope and emits no event. Register the id and enqueue
synchronously before any `await`, so a following cancel can find it. A
successful start invoke remains pending until main has emitted that id's end;
then it resolves `{ok:true,data:{requestId}}`. This result is a transport
settlement, **not** a success marker and carries no answer or end reason.
The end may arrive before the invoke resolves, including for an immediate
failure. Duplicate ids are rejected as `INVALID_PAYLOAD` without starting work;
retain a sender-lifetime seen-id set and release it with the sender. An
unexpected failure before admission uses the guard envelope; after admission it
must terminate as an `error` end. Renderer bridge rejection maps to the
`use-ipc-result.ts` convention (`INTERNAL`, “The main process did not respond.”).

The event listener is installed **before** invoking start. It accepts only its
own id, validates the strict schema and sequence, and appends in order. A gap,
duplicate or malformed event for that id before end is a protocol error, never
success: preserve the already-rendered text, mark incomplete, request
cancellation and unsubscribe. Once end is observed, unsubscribe and ignore any
late event; main must never emit one. When the start promise settles successfully but
no end has been observed, allow up to 1 second for delivery ordering and then
mark `INTERNAL` incomplete and unsubscribe. On a rejected invoke or failed
admission, mark error immediately; do not wait for an end that cannot arrive.
A 30-second no-event watchdog, reset by each valid event, also fails an active
request, requests cancellation and unsubscribes if main/transport hangs. These
bounds are liveness failures, not evidence of completion; use fake clocks in
tests. Ignore late events/results once locally terminal. Thus a missing final
marker cannot become success even if the invoke resolves normally.

## Egress ledger, batching and deadlines

The main ask service writes `model_call_log` via Drizzle migration **0005**,
sequenced after #104's **0004**. One row per actual model call records `id`,
`endpoint`, `started_at`, `purpose` (`ask` or `model_chat`), nullable
`duration_ms` while in progress, and `outcome`
(`in_progress`, `complete`, `error`, `cancelled`, or `interrupted`). Never
store the key, any header value, any URL credential or raw errors; request and
response text are stored locally and bounded; redact credentials, query,
fragment and secret-bearing path segments from the
endpoint. Insert before egress; fail closed if the insert fails. Finalize duration
and outcome before reporting terminal success; do not retry a call on a ledger
failure. On startup mark abandoned `in_progress` rows `interrupted` with elapsed
duration. #55 later reads this table and adds the ledger UI. The renderer never
writes ledger rows; queued/cancelled-before-start work is not a model call.
Instrument the existing one-shot `model:chat` path with the same ledger rules,
so no actual model call bypasses logging. Config/admission failures before
network egress create no call row.

Bound `webContents.send`: coalesce text deltas and flush at **50 ms or 4 KiB**
of UTF-8, whichever comes first, splitting on character boundaries. Pull the
provider incrementally and pause reads while a flush is pending (producer
backpressure). Count total answer UTF-8 bytes, including buffered text; cap at
**1 MiB**. On exceeding the
cap, abort the provider, flush only already accepted text, and end once with a
sanitized typed `MODEL_INVALID_RESPONSE` error; never send excess bytes. Flush
accepted buffered text before a live document's end, sequence each emitted
event exactly once, and discard buffers on document destruction/navigation.
Electron offers no send acknowledgement here: the cap bounds output per answer
and the FIFO bounds admitted work, not the transport's aggregate backlog across
answers. Never claim a drain signal or buffer unbounded provider output; stop
reading/abort at the cap.

For active calls use **15 s to first response byte**, **15 s idle between
response chunks**, and a **120 s overall ceiling** from provider start, instead
of the one-shot 30 s whole-call timeout. Each deadline aborts the provider and
ends once with typed `timeout` / `MODEL_TIMEOUT`, preserving accepted partial
text. Timers stop at termination; queued work has no provider deadline. The
renderer watchdog below remains a separate transport-liveness backstop.

## Preload, ownership and lifecycle

No localhost HTTP: `AGENTS.md` and the system map forbid a localhost server in
the app. Use the existing context-isolated bridge and named functions only;
never expose `ipcRenderer`, raw channel names, the Electron event object, or a
generic send/on API. Extend `DeskApi` and `src/preload/index.ts` with:

```ts
startAsk(request: AskRequest): Promise<AskStartResult>
cancelAsk(request: AskCancelRequest): Promise<AskCancelResult>
onAskEvent(listener: (event: AskEvent) => void): () => void
```

`onAskEvent` registers a private `ipcRenderer.on(IPC_CHANNELS.askEvent, ... )`
wrapper that passes only the payload, and returns an idempotent function that
removes that **same** wrapper. Each request owns one subscription; remove it on
end, admission failure, local protocol/transport failure, or disposal. No
`removeAllListeners`. Main sends only to the `webContents` that originated the
validated top-level renderer request, never broadcasts. Ownership is scoped to
that `webContents` and its current document: a different sender cannot cancel
or receive the stream even if it knows an id. Start/cancel both use the sender
URL trust check before strict payload validation; cancel additionally checks
ownership, returning a generic failure for a non-owner. Ensure no subframe can
start work which would be delivered to the top frame. Validate identity again
before sends; do not send to a destroyed or navigated document.

For each renderer document main holds a FIFO of accepted requests, with at most
one provider call running. The renderer accepts a second ask while the first
runs, immediately appends its question and a queued answer placeholder, and
invokes start with a new id. Main queues it; only after the preceding request
ends/cancels does it start the next. The UI retains submission order regardless
of completion order; chunks are routed by id, never to the currently selected
answer. A queued request receives no chunk until active. Queue admission is
bounded to 10 pending requests per document (in addition to one active);
excess start returns a new typed `ASK_QUEUE_FULL` envelope, no event. A queued
request does not run the 30-second no-event watchdog until it becomes active:
main emits a first `chunk` or `end` when it runs, but because there is no
activation event, renderer instead arms its no-event watchdog only when the
preceding local request reaches a terminal state. If the renderer has no
preceding local request, arm it at admission. Queue tracking must advance for
admission failures and cancelled entries too. The 1-second settlement grace
applies independently for each settled start.

Cancel is user-initiated per answer, and also automatic on view disposal,
renderer reload/navigation, or window destruction. Main atomically marks an
accepted queued/active id terminal, removes queued work or aborts the active
provider with its `AbortSignal`, emits exactly one `cancelled` end if its
original document is still live, and ignores all later provider yields/errors.
It then starts the next FIFO item without waiting for an uncooperative provider.
The cancel result is `cancelled:true` if it won the terminal race, `false` if
that same document's id was already terminal or unknown; repeated cancel is
safe. If completion wins first, the complete end remains authoritative. On
user cancellation keep the question and any partial answer, visibly labelled
cancelled/incomplete. Release the per-request listener after its end; if
cancel invoke fails/rejects or no end arrives within 1 second of requesting
cancel, mark locally cancelled, unsubscribe, and best-effort cancel again
(main's lifecycle cleanup is the backstop). On leaving the conversation view, cancel all pending asks and
unsubscribe immediately; keep their text in a renderer-owned conversation
store mounted above view navigation, marked cancelled, for return to the view.
On reload, cross-document navigation or destruction main aborts all work and
drops queue/ownership without sending into the replacement document. Reload
starts an empty conversation: no persistence, replay, or inferred success.
React StrictMode effect cleanup must not start an ask or leave duplicate
listeners; only an explicit user submit starts work.

## Provider seam and framing

The minimal main-only addition to the existing client is:

```ts
interface AskProvider {
  stream(question: string, signal: AbortSignal): AsyncIterable<
    | { type: 'text'; text: string }
    | { type: 'complete' }
    | { type: 'error'; error: ModelError }
  >
}
```

The adapter emits text incrementally, then exactly one explicit complete or
error; an iterator ending, throwing, or being cut off without a complete/error
is an error, not complete. Map typed `ModelError` as the existing handler does;
map unexpected throws to `INTERNAL`. Main owns the abort controller and the
end-event arbitration; provider output after a terminal decision is discarded.
For the existing OpenAI-compatible endpoint, add a true incremental streaming
request using its existing settings/key, `fetch`, the streaming deadlines above and manual redirect
policy: POST the existing chat-completions body with `stream: true`. Decode
UTF-8 incrementally and parse server-sent events across arbitrary byte
boundaries, CRLF or LF lines, blank-line event separators and multiple `data:`
lines; ignore comments. For choice index 0, emit each nonempty string
`delta.content` in order; tolerate role-only/empty deltas and other choices.
Remember `finish_reason: 'stop'` for choice 0 and emit complete only upon the
subsequent `data: [DONE]` marker. A malformed JSON/data frame, malformed
choice 0 content, EOF before `[DONE]`, `[DONE]` without a normal stop,
truncation/`length`, or any other non-success stop is
`MODEL_INVALID_RESPONSE`, preserving prior text. For a non-`stop` finish reason
use the fixed safe error message `The answer was truncated.`; the renderer uses
that typed code/message to show `Truncated`, without adding a wire field. Never
complete merely on a finish reason or transport EOF. HTTP, network, authorization, rate-limit and
timeout errors use existing model error kinds. No provider-protocol bytes or credentials are sent to the renderer.
The precise compatibility with configured providers must be confirmed by the
owner before release; this does not authorize a new SDK or select a vendor.

## Renderer state and accessibility

One text input and submit control are the only ask path. Each submission has an
independent answer state: `idle → submitting → streaming → complete | error |
cancelled`; a start may also go directly from `submitting` to any terminal
state (including an empty successful answer). `submitting` includes queued and
waiting for the first chunk; `streaming` begins on the first chunk. Terminal
states never transition again. Retain question and answer pairs in submission
order, including empty/failed answers, throughout the renderer session. Show
an inline typed error message and `data-error-code` in the answer on error,
including before the first chunk. Keep every partial chunk on failure. Mark the
answer DOM with `data-answer-state`: `streaming` while submitting/streaming,
`complete` only on the complete end (the done event), `failed` on error, and
`cancelled` on cancellation. A provider `finish_reason` other than `stop` is
visibly labelled `Truncated`, ends as an error, and is never complete. Failed
and cancelled answers also show “Incomplete”; tests assert the state attribute,
never infer completion from text.

The answer text itself is not a live region: fast tokens must not continually
interrupt speech. A separate `role="status" aria-live="polite"` announces
streaming once per answer and its terminal status once; if progress updates are
shown, coalesce them to at most one per second and do not re-announce the full
answer. No assertive per-token alert. Provide an accessible label for the ask
input and each Cancel control; retain normal keyboard form submission and
visible focus. Observe D27/D59: do not remove/restyle the face or add new face
work, colours, gradients or glows. A slow active ask may use the existing
`useFaceWait` pattern, releasing quietly on error/cancel per D43.

## Acceptance criteria (given / when / then)

1. **Single path / lost submission.** Given the conversation, when a user
   submits a nonblank question through the labelled box, then exactly one
   question and one answer placeholder appear in order, and one typed start is
   sent; whitespace-only input is not sent.
2. **Buffered instead of streaming.** Given a controlled provider, when it
   emits chunk A and pauses before B, then A is visible before B is delivered;
   after B and `complete`, both chunks and the question remain in order.
3. **Silent failure.** Given an ask failing before its first chunk, when the
   typed end error arrives, then its code and user-facing message appear in the
   conversation instead of an empty answer.
4. **Lost partial text / false success.** Given A has rendered, when a typed
   error end arrives, then A remains visible, the error is shown, and the DOM
   says `failed` and visibly “Incomplete”, not `complete`.
5. **Unterminated success.** Given an accepted stream yields A but the
   provider ends without its success marker, or the invoke settles without an
   end event, when the framing/grace rule runs, then A remains and the answer
   is a typed incomplete error, never complete.
6. **Runaway work / listener leak.** Given an active or queued ask, when the
   user cancels, then provider work is aborted or removed, no chunk follows
   the single cancelled end, partial text remains visibly incomplete, and its
   listener is removed. A repeated cancel does not start or end it twice.
7. **Cross-talk / overtaking.** Given two quick asks, when the first streams
   and the second is queued, then distinct ids route each chunk to its own
   answer, provider calls run FIFO, and question/answer pairs retain submission
   order. Cancel the first and the second still starts; an unrelated sender
   cannot cancel or receive either stream.
8. **Terminal ambiguity.** Given complete, error and cancelled answers, when
   inspecting the DOM, then their `data-answer-state` values differ and only
   complete lacks the visible incomplete label. No event after an end changes
   any answer.
9. **Lifecycle leak.** Given active and queued asks, when leaving the view,
   then both are cancelled and listeners removed, while partial conversation
   text remains available on return. When the renderer reloads, main aborts
   its old work and the new document starts empty without receiving old events.
10. **Screen-reader flood.** Given rapidly arriving chunks, when the answer
    streams, then visible text updates incrementally but polite status
    announcements are bounded as above and no token-by-token alert fires.
11. **Untrusted or invalid input / queue overflow.** Given an untrusted sender,
    invalid/duplicate request, or a full queue, when start is invoked, then a
    typed envelope is returned, no provider work starts, and no event is sent.

## Verifier test plan — D62 budget

Verifier writes compact behavioural tests, no goldens; builder does not write or
weaken them. Report production LOC and **all** added test LOC (including review
and verifier tests) separately in the implementation PR; combined test LOC must
stay at or below roughly 2× production LOC. Use a small controlled async
provider and fake bridge; reuse helpers and `it.each` rather than repeating
harnesses. If the required safety cases cannot fit, stop and ask the owner
rather than silently dropping them. Table rows below each name the regression.

| `it.each` table / row | Regression pinned |
| --- | --- |
| state: first chunk, then complete | buffered answer; A renders before B, order preserved |
| state: immediate error; error after A | empty error; partial text dropped |
| state: cancel queued; cancel active; cancel after complete | unwanted work; late emissions; terminal race |
| state: second ask queued; first cancelled then second runs | mixed ids, FIFO overtaking, stuck queue |
| state: navigate away; reload; StrictMode cleanup | stale text/event, leaked listener/work, duplicate submit |
| state: fast chunks, terminal | live-region speech flood; missing final announcement |
| frame: explicit complete; typed error; provider EOF | success without marker; missing typed error |
| frame: split bytes; invalid frame; truncated/length stop | network boundary corruption; partial treated complete; assert state and truncated label |
| flow: flush time/size; cap; first-byte/idle/overall deadlines | unbounded sends/bytes or hanging call; typed terminal error and partial state |
| ledger: success/error/cancel/crash; insert/finalize failure | missing, duplicate or secret-bearing row; egress despite failed insert |
| frame: seq gap; duplicate; malformed; after end | missing or reordered chunk; late event mutates completed answer |
| frame: resolved invoke without end; rejected invoke; watchdog | transport loss mistaken for success or perpetual spinner |
| IPC: untrusted; invalid; duplicate id; wrong owner; full queue | validation/trust bypass or provider started on rejection |

Test with controlled delayed chunks and fake timers; inspect DOM state, text,
listener counts, abort signals, event order and call counts, not timing guesses.
Add a negative control for the end-marker rule and one for id routing during
review. Do not add #42 packaged e2e, live provider/network tests, credentials,
SDK protocol matrix, persisted-history tests, screen-reader hardware tests,
visual goldens, or tests of the face internals in #39. No new dependencies.

## Out of scope and owner questions

Out: #40 sources/citations, #41 approvals, #42 e2e, conversation persistence,
history/multi-turn context (issue #39 asks only for individual questions),
provider selection/configuration UI, new dependencies, and new face work.
Opening-brief integration follows #6 and must not replace the ask conversation.

Owner decisions before implementation/release:

1. Is the existing configured OpenAI-compatible endpoint the intended alpha
   streaming target? Alternatives: extend that existing fetch client, ship an
   explicitly labelled deterministic local stub for an internal alpha only, or
   select another provider/SDK in a separate decision. Stub-only production does
   not meet the issue's agent-answer criterion. Any new dependency requires MIT
   licence review (including the dependency tree under engagement practice);
   non-MIT and copyleft rules in `AGENTS.md` remain binding. No SDK is selected.
2. Are FIFO, the 10-pending bound, cancel-on-navigation and the specified
   batching/deadline bounds acceptable defaults? Session-only history is decided.
3. What provider success terminators and non-success stop reasons must the
   configured compatible endpoint support? A missing explicit success marker
   remains an error regardless of the answer.
4. Is a one-question/no-history provider call sufficient for alpha, or should a
   separately scoped multi-turn/context ticket be scheduled?
