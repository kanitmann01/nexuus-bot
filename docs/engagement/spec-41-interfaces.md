# Spec 41 - approval of proposed actions

**Reconciled contract (2026-12-08).** Stream: [spec-39](spec-39-interfaces.md) is canonical.
A1: Main logs every model call; the key, any header value and any URL credential are never stored; request and response text are stored locally, bounded.
A2: `composeBrief` is deterministic, with no model call or narrative; narrative follows #55.
A3: `inbox.mark_read` is the single local, once-executed approval action.
A4: Conversation is window-lifetime memory only, with no history migration.

Issue #41; documentation contract for the verifier and builder. This spec adds
only the action path to #39, which is being specified concurrently. #40 remains
a prerequisite. No face work (D59), new dependencies or goldens. The owner has selected the alpha action below.

## Security boundary and alpha action

Ship exactly one closed action: `inbox.mark_read`, parameters
`{ itemId: string }`. It changes the local inbox item's `read` flag to true;
it never sends data, deletes a message, or changes a file outside the existing
SQLite database. This is useful and reversible by future product work, and its
single local, transactional effect makes crash and replay guarantees
implementable without promising exactly-once delivery to an external system.
The item must exist and be unread. Eligible IDs match
`^[A-Za-z0-9_-]{1,32}$`; reject all other IDs rather than displaying an
ambiguous, clipped or control-character-bearing target. The ID is the target
identity, not a title or model-generated description.

A model can *propose* this action in a completed answer; it cannot call the
executor, approve, select a confirmation result, or perform a side effect.
Treat model output, renderer code and every renderer IPC argument as hostile.
The existing sender-URL guard is necessary but is not an authorization check:
a compromised renderer has the trusted URL, sees proposal IDs and can invoke
any exposed bridge method without a click. Therefore the card's Approve button
only requests a **main-owned native confirmation**, not execution. Main builds
that confirmation from its own immutable proposal, and accepts only its native
Approve result. A forged request with a valid ID may open that dialog, but cannot
bypass it; a forged unknown ID, changed payload or replay is refused before
any dialog or effect. Native OS input/UI, main and the local database are inside
the trust boundary; a malicious OS, other local processes modifying the DB,
and an attacker controlling native input are not defended against. The renderer
can lie about a card: the native confirmation is the authoritative display of
exactly what will execute, not proof that the renderer displayed it honestly.

## Assumptions about #39

- Main receives the answer as ordered chunks on `ask:event`, associated with
  `requestId`, followed by one `end`; only reason `complete` is success.
- A `requestId` identifies one invocation and is associated in main with
  the originating window/webContents. #41 only accepts proposals from that
  invocation's normal final end, not from partial chunks, cancellation, error or
  truncated/incomplete output. If #39 cannot provide those facts, block #41
  integration rather than infer success from a stream closing.
- #41 uses separate `action:proposed` main → originating renderer events with
  proposal id, action id and exact params; `action:approve` and `action:dismiss`
  are invokes carrying proposal id and payload hash. This channel is independent
  of `ask:event` ordering: proposal may arrive before or after the final text.
- #39 does not execute tools. #41's trailing proposal block is a text protocol,
  not a claim about #39's eventual tool-call or structured-output interface;
  reconcile the adapter if #39 chooses a different transport, preserving this
  contract and its tests.

## Proposal creation and lifetime

Main instructs the model that it may append at most one block at the very end
of an otherwise normal answer, with no text after it except whitespace:

````text
```nexuus-action
{"action":"inbox.mark_read","params":{"itemId":"welcome"}}
```
````

Main parses the final accumulated answer, not renderer-supplied text. Exactly
one complete trailing fenced block with language `nexuus-action` is accepted;
its content is JSON parsed with the strict action schema below. Multiple blocks,
malformed JSON, unknown actions/keys, invalid IDs, missing/unread-false targets,
or an unsuccessful end produce no proposal and no effect. Normal answer text
remains #39's responsibility; the block is untrusted and never itself an
approval. Limit the block to 512 UTF-8 bytes before parsing. The parser must not
interpret instructions or execute arbitrary actions from answer text.

For an accepted block main generates a fresh cryptographically random UUIDv4
`proposalId` (the binding nonce; never model- or renderer-chosen), captures the
exact validated action and params, request id, owning top-level
webContents/frame and window, and stores this immutable record in main memory.
Each invocation yields at most one proposal. Publish it once to that window
only, on `action:proposed`. Repeated identical model outputs are independent
proposals with distinct IDs, never a reusable grant. The renderer cannot create,
update or register proposals via IPC. Main must revalidate target eligibility
at creation and immediately before execution.

A pending proposal becomes invalid on dismissal, native cancellation, window
close, renderer navigation/reload/crash, app quit, a replacement/new invocation
in that window, or loss of its pending record on main restart. Invalidate on
these events even with a dialog open; a later dialog result must be ignored.
No pending proposal or confirmation is restored on startup; there is no timer
or silent auto-approval. Until invalidation only one approval attempt may be in
flight for an ID. Main locks it synchronously before awaiting the native dialog;
concurrent requests are refused. Dismissal can invalidate a dialog in flight.

## Typed interface and wiring

These are the complete #41 additions; use strict Zod objects, inferred types and
existing `IpcResult<T>` envelope conventions. Do not export unused schemas/types
from `ipc-contract.ts` (D64). Proposal UUIDs must be valid v4 UUIDs;
`requestId` uses #39's UUID validator.

```ts
type Action = {
  action: 'inbox.mark_read'
  params: { itemId: string } // regex and length above, no trimming/coercion
}
type Proposal = {
  proposalId: string // main-generated UUIDv4
  requestId: string
  action: Action['action']
  params: Action['params']
  payloadHash: string
}
type ApproveRequest = { proposalId: string; payloadHash: string }
type ApproveData = { proposalId: string; status: 'executed' | 'cancelled' }
type DismissRequest = { proposalId: string; payloadHash: string }
type DismissData = { proposalId: string; status: 'dismissed' }
// approve/dismiss responses: IpcResult<ApproveData> / IpcResult<DismissData>
```

`payloadHash` is lowercase hex SHA-256 of the UTF-8 existing `canonicalJson`
serialization of the strict `{ action, params }` payload. Main computes it from
its immutable record and includes it in the proposal; renderer echoes it on
both invokes. Main recomputes and compares it before any dialog or dismissal.
A hash is a binding check, not consent or authorization; only main's stored
payload is executed and native confirmation remains mandatory.

Add channel constants `actionProposed: 'action:proposed'`,
`actionApprove: 'action:approve'`, `actionDismiss: 'action:dismiss'`; add named
preload/`DeskApi` methods `onActionProposed(callback): () => void`,
`approveAction(request): Promise<IpcResult<ApproveData>>`, and
`dismissAction(request): Promise<IpcResult<DismissData>>`. The subscription's
returned function removes that exact listener. Parse outbound proposal events and
responses as well as inbound requests. The event is notification, not authority;
main never accepts a renderer event or request to register a proposal.

For both invoke handlers check existing `isAllowedNavigationTarget` first,
then additionally require the actual live originating window's top-level frame
and webContents to match the record; URL alone is insufficient. Strictly parse
requests; unknown keys, malformed IDs or types return `INVALID_PAYLOAD`;
untrusted URL/frame/window, including a known proposal owned by another window,
returns `UNTRUSTED_SENDER`. For a well-formed but
unknown, stale, already consumed, in-flight, or mismatched payload hash,
return `ACTION_UNAVAILABLE` with a fixed non-sensitive message and
no effect. A native dialog cancellation returns successful `cancelled` and
invalidates the ID; a successful dismissal returns `dismissed` and invalidates
it. Unknown/repeated dismiss is `ACTION_UNAVAILABLE`. Add that one error code to
`ipcErrorCodeSchema`. Use `guardIpcHandlerAsync` for async approval and the
existing guard for dismissal: unexpected errors become `INTERNAL` without
stack/DB details. Never report `executed` unless the transaction committed.

On approve main compares the supplied payload hash with the stored action and
parameters; it executes only stored values. It rechecks record,
owner and lifecycle after the dialog returns and at the transaction boundary.
The native parented dialog is main-created, modal, default/cancel button
`Cancel`, with explicit `Approve` as the only affirmative result; close, Escape,
error or a destroyed parent are cancellation. Its fixed text names the operation
and the *complete* ID, e.g. `Mark inbox item as read?` and `Item ID: welcome`,
with no model-provided copy or hidden parameters. Both the card and the native
dialog show that exact action and ID. Verify the full ID is visible on supported
OSes; do not execute if the trusted confirmation cannot display it in full.
A renderer assertion that it displayed something, a nonce by itself, or an
allowed sender URL is never evidence of human consent.

## Execution, atomicity and recovery

Add a migration after #39's 0005 (use **0006** if next) for a local
execution-receipt table keyed by `proposalId` (UUID
text primary key); it is a replay tombstone, not a general activity ledger.
Inside **one synchronous SQLite transaction**, after native approval and the
final lifecycle/target checks: insert the unique receipt, conditionally update
`inbox_items` where `id = stored.itemId AND read = false`, require exactly one
row updated, then commit. Insert and update roll back together on any failure;
no async gap or external side effect is allowed inside this transaction. Use
stored parameters only. A duplicate receipt, missing or already-read target, or
failed conditional update fails closed with `ACTION_UNAVAILABLE`; an
unexpected database failure returns `INTERNAL`. Invalidate/consume the in-memory
proposal on any post-confirmation outcome, including DB failure. A receipt is
never reused or deleted as part of #41. SQLite commit is the only execution
point: after it there is exactly one local flag update and receipt, before it
there is neither. No retry of an approval, transaction or external action is
performed automatically.

If main crashes before commit, SQLite rolls back, pending state is gone and no
execution occurs; if it crashes after commit but before response, the receipt
and update survive, and restart must not replay them. The user may not know
which happened: show `Outcome unknown; check the inbox` on a lost bridge/result,
not success or a Retry-approve button. If the dialog is open on quit/close,
invalidate and do nothing; once the synchronous transaction has started it
finishes or rolls back before normal close handling, and a crash follows the
rules above. This guarantees at-most-once across crashes, not eventual execution.
There is no partial committed effect for this single DB action. For a DB failure
show failure/unknown as appropriate and say no new approval is active; a fresh
model invocation is required. Do not generalize these guarantees to network or
nontransactional future actions.

## Card and user-visible states

A valid event for the current request renders one accessible card with
`Mark inbox item as read`, the full item ID, `Approve` and `Dismiss`. No effect
occurs on arrival or render. Approve disables both controls while waiting and
opens the native confirmation; only an explicit native Approve executes. Native
Cancel/close shows `Cancelled; nothing changed`; Dismiss shows `Dismissed;
nothing changed`. Success shows `Marked as read` with the same ID; a refused
stale/mutated/replayed request shows `This proposal is no longer available`.
Unexpected failures show a fixed safe failure, and lost responses show the
unknown-outcome guidance above. No action button remains for a consumed or
invalidated card. Stale events/results must not resurrect a card after a newer
invocation, dismissal, unmount or navigation. Native confirmation, not the card,
is the authoritative security surface. Reuse existing styles; no face changes.

## Acceptance criteria (given / when / then; regression pinned)

1. **Unapproved side effect:** Given one valid completed proposal, when its card
   arrives or renders, then action and full ID are shown and the DB is unchanged.
2. **Approval executes exactly once:** Given a live unread target, when Approve
   is requested and the native dialog's Approve is chosen, then exactly one
   conditional update and receipt commit, and the card reports success.
3. **Replay/double click:** Given a request in flight or already consumed, when
   another approve for the same ID arrives (including after restart), then it is
   refused, with no second dialog or update.
4. **Tampering:** Given a live proposal, when the ID or payload hash is changed,
   or an action/parameter/extra field is added to an invoke, then the request
   is refused before a dialog and no row changes. An allowed-URL compromised renderer calling with
   the correct payload still cannot execute without native confirmation.
5. **Dismissal/cancellation:** Given a live proposal, when Dismiss, native
   Cancel, Escape or dialog close occurs, then it is invalidated and executes
   nothing; a late native Approve or replay is refused.
6. **Crash duplicate:** Given approval, when main crashes immediately before or
   immediately after transaction commit, then restart does not execute again;
   pre-commit leaves no receipt/update, post-commit leaves exactly one of each,
   and a lost response is not presented as success.
7. **What was shown:** Given native approval, when the DB transaction runs,
   then its action and complete item ID equal the immutable proposal and the
   exact text displayed in the main-owned native confirmation; changing renderer
   state or payload cannot change them.
8. **Lifecycle and race:** Given a pending or confirming proposal, when its
   window closes, reloads, navigates, crashes, quits, or a new invocation
   replaces it, then a late result cannot execute it. Given two simultaneous
   approves, at most one native dialog and at most one transaction occur.
9. **Invalid model output / stale target:** Given malformed, multiple, oversized,
   unknown or incomplete model blocks, a non-success end, or an absent/already
   read target, when the invocation ends or execution is attempted, then no
   effect occurs and no invalid proposal can be approved.
10. **Trust and error envelope:** Given an untrusted URL/frame/window, malformed
    request, or an injected DB failure, when IPC is invoked, then the specified
    typed error is returned without leaking details or committing a partial
    change; a valid-URL forged call cannot bypass native consent.

## Test plan and budget (verifier owns tests)

D62: report production and test LOC **separately** in the implementation PR;
count added/changed lines for each, including migration and review/verifier
coverage, and keep total test LOC at or below roughly 2x production LOC. Planning
estimate: 250-350 production LOC, 350-600 test LOC (upper bound must still be
<= 2x the actual production count). If the budget cannot cover a security row,
stop for owner direction rather than delete/weaken it. Reuse compact fixtures,
table-driven cases and injected native-dialog/DB boundaries; no goldens.
Every test names the regression it pins.

| Layer / table-driven rows | Regression pinned |
| --- | --- |
| Proposal parser: valid; malformed JSON; duplicate blocks; unknown action/key; 513-byte block; invalid ID; unsuccessful/incomplete end | Model text executes or creates an unsafe proposal |
| IPC: wrong URL/frame/window; invalid shape/extra field; forged proposal ID; mutated hash; extra action or itemId | Compromised renderer forges or tampers with authority |
| Approval: correct request before/after native Approve; native Cancel/close/Escape; concurrent approve; replay; dismissal including dialog race | No consent, double execution, replay, or late execution |
| SQLite using a real temporary DB: successful update + receipt; missing/read item; injected error after receipt insert; duplicate receipt | Non-atomic partial write or duplicate execution |
| Crash/reopen: terminate at before-commit and after-commit-before-response boundaries; inspect DB and attempt replay after restart | Crash recovery silently double-executes or claims success |
| Lifecycle: close, reload/navigation, renderer crash, quit, replacement invocation with delayed native result | Stale approval survives its owner/invocation |
| Dialog spy plus executor capture: compare exact action and ID in native dialog, immutable record, transaction; mutate renderer/request | Executed parameters differ from those actually shown |
| Renderer component: card, busy, cancel, dismiss, success, unavailable, lost response, stale event/result | Misleading state, accidental retry, or stale card |
| Packaged Electron smoke on supported OSes: full 32-character ID in native confirmation, explicit Approve/Cancel, close while pending | Native confirmation inaccessible/clipped or bypassed |

Automated dialog tests use injected results; packaged checks must exercise the
actual main-owned dialog and native input, not a renderer mock. For OSes where
native-dialog automation cannot prove full visibility, document manual evidence
and block shipping that OS until verified. No timing-only assertions or goldens.

## Out of scope and owner questions

Out: additional action types, sending messages/network effects, undo, bulk or
persistent approvals, editable proposals, a general action framework, general
audit ledger (#55), model tool execution, face work, and changes to #39's stream
contract. This is not authorization against a compromised operating system.

Owner product questions (defaults above stand until overridden):
1. A non-SQLite/external future action requires a new crash/idempotency contract.
2. Is the two-step card plus native confirmation acceptable for this risk level,
   and is the stable item ID sufficient for users to identify the inbox item?
3. Should a dismissed/cancelled action be reproposed in a later answer, and
   should a future release offer undo or an activity history?
