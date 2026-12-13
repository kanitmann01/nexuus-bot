# Spec 40 - source names in streamed answers

**Reconciled contract (2026-12-08).** Stream: [spec-39](spec-39-interfaces.md) is canonical.
A1: Main logs every model call; the key, any header value and any URL credential are never stored; request and response text are stored locally, bounded.
A2: `composeBrief` is deterministic, with no model call or narrative; narrative follows #55.
A3: `inbox.mark_read` is the single local, once-executed approval action.
A4: Conversation is window-lifetime memory only, with no history migration.

Refines issue #40, blocked by #39. This interface conforms to #39's stream. #40 adds source
names to #39's answer, not another stream, retrieval system or citation engine.
At base `917ab52`, the model client is one-shot, the workbook reader reads
`workbook.csv`, and no ask stream or retrieval provenance exists. The older
system map's statements that there is no workbook reader are stale.

## Assumptions about #39

1. Renderer-generated `requestId` identifies a request; `ask:start` and
   `ask:cancel` are invokes, and `ask:event` goes only to its originating
   webContents. Events have contiguous `seq` from 0: zero or more `chunk`
   events followed by exactly one `end` (`complete`, `error`, or `cancelled`).
   Nothing follows an end; a missing end is failure, never an empty source list.
2. Only the `complete` end carries required ordered `sources: { name: string }[]`;
   main deduplicates by source identity, emits display names only and never a
   path. There are no source chunks or separate source events. Error and
   cancelled ends do not assert which sources were read.
3. The list describes inputs actually consumed as model context within that
   request; if there are none it is `[]`. #40 adds no retrieval beyond the one
   bounded reader below (see "Context reader (D78)"). Strict shared schemas,
   inferred types and preload preserve the complete-end payload.

## What a source is

A source is an input from which main actually consumed material for this
answer's model input, not a source merely configured, inspected for a different
purpose, named by model text, inferred from the answer, or unsuccessfully read.
The list is source-level, not claim-level: it means “read”, not “proves every
statement”. User-entered prompt text is not itself a source. If an input is
successfully read but is not passed as answer context, do not list it.

Identity is **main-only** and scoped to the read input, not a workbook row ID,
model-generated citation, display name, or new persistent identifier. For the
currently supported CSV, use the normalized absolute path actually used to read
`workbook.csv`, captured at read time (not the current folder at end time);
repeated reads through that same path are one source. No `realpath` or
filesystem-identity promise: aliases/symlinks through different paths may be
separate, and a move or folder change may yield a different identity. The path
never crosses in #40 metadata. No database migration or cross-answer identity
is needed. If #39 consumes another input type, its existing main-side reader
must supply its own type-namespaced, request-stable identity and safe display
name at the point the input is consumed; #40 does not add such a reader.

Main records each consumed source in first-consumption order, deduplicating by
identity before serialization. Resolve the display name in main from the
reader's trusted source metadata, never by parsing model output or having the
renderer derive it from a path or ID. The workbook name is the fixed
`workbook.csv`. For another file reader use its filename component, not its
full path; for non-file inputs use the reader's human-facing source label, not
its key. A label that is absent, blank, or cannot be resolved to a safe display
name becomes the exact text `Source name unavailable`; do not expose a path or
ID as fallback. Retain the known source identity and list it once even if its
name is unavailable. A failed read is not a consumed source. If a consumed
input has no available identity at all, retain one unavailable entry per such
consumption instead of silently dropping it or claiming zero sources; do not
pretend unknown identities are equal. Two distinct identities with the same
display name remain two entries; two occurrences of one identity remain one,
even when its name appears in multiple places in the answer. On a repeated
identity, keep the first resolved name (including the unavailable fallback).
The list is a snapshot per request; later folder changes do not relabel it.

## Context reader (D78)

Recon of merged #39 found the ask service passes only the question to the model
and hardcodes `sources: []`, so without a reader #40 could only ever emit an
empty list proven by a fake. The bounded exception is one module,
`src/main/ask/ask-context.ts`, exporting
`gatherAskContext({ database, dataSourcePath })` and returning
`{ text, sources }` for the ask service to add to the model input. Both inputs
are injected, so tests use fakes and need no second production reader.

- **Caps.** At most 50 changed workbook rows from the existing
  `readWorkbookDelta` and at most 20 unread inbox items, newest first. No
  pagination, no search, no indexed retrieval.
- **Identities** are main-only: `workbook:<resolved path>/workbook.csv` and
  `inbox:<id>`. They never cross in metadata, and within this reader an identity
  is always available, so the "no identity at all" fallback entry is not
  reachable here.
- **Display names** are display names only: `workbook.csv`, the trimmed inbox
  item title, and the exact fallback `Source name unavailable`.
- **A failed read contributes nothing** - no placeholder text and no source
  entry; the answer proceeds with whatever else was read.
- **Ordering** is first-consumption order, deduplicated by identity before
  serialization.
- **Snapshot per request**: the context is gathered once per ask and does not
  follow a later folder change.

Constraints: no migration, no new dependency, no new golden, and the outbound
ledger records byte counts and bounded request and response text (D66
superseded for prompt and answer text only, per D101). The earlier "#40 adds
no retrieval" line is superseded **only** for this single capped reader; it
still forbids
scanning the configured data directory, indexing, per-claim citation and extra
reads.

## Smallest shared contract addition

Choose **one final source list**, not per-chunk provenance: #40 asks which
sources were read, not which span a source supports. Per-chunk attribution
would require a mapping the current readers/model do not supply, and a
single-caller citation abstraction would violate D64. No markers or links are
implied by a list of inputs. Add the following in the shared file that owns
#39's stream schemas, alongside its existing Zod import:

```ts
export const answerSourceSchema = z.strictObject({
  name: z.string().trim().min(1),
})
export type AnswerSource = z.infer<typeof answerSourceSchema>

// Extend #39's *complete end variant*, not its whole union:
// completeEndSchema = existingCompleteEndSchema.extend({
//   sources: z.array(answerSourceSchema),
// })
// The existing inferred end-event and stream-union types now include sources:
// sources: AnswerSource[]
```

`existingCompleteEndSchema` denotes #39's complete end variant, including
`requestId`, `seq`, discriminant and reason; this is a patch, not a new shape.
Keep its unknown-key policy;
if it or an enclosing object is strict, explicitly extend the applicable
schema before parsing, otherwise strict parsing rejects `sources` (or a
non-strict parser may strip it). The source object itself is always strict.
`sources` is **required**, including `[]`, on complete ends only; it is not
optional, nullable, or defaulted. Missing/invalid metadata is a contract
failure, not evidence of no sources. There is no path, ID, row ID, or model
citation in this wire shape. Names are normalized by the schema's trim; main
must apply the naming/fallback rule before emitting, not rely on validation to
fix an invalid value. Export only what #39's consumers need; if touching
`src/shared/ipc-contract.ts`, remove unused exports as required by D64.

The existing main producer attaches the list at end; preload and its named desk
API carry the updated #39 event and inferred type unchanged. The renderer
stores it only for the matching answer. Source collection is request-local and
occurs when input is actually used; do not scan the configured data directory,
perform extra reads, ask the model for names, or add an IPC call. Error and
cancellation carry no source metadata; retain
#39's partial-answer state without claiming sources. Do not display a definitive
empty state before a complete end or on any failure/cancellation.

## Renderer

After a complete end event for a retained answer, show a plain `Sources`
heading and a semantic unordered list, one `li` per received entry in order.
With `[]`, show `No sources read.` instead of an empty list. Before complete,
including on error/cancellation, show neither an empty state nor a partial list. Treat display names as React text children, not
HTML, markup, URLs, titles containing paths, or `dangerouslySetInnerHTML`.
An unavailable name is displayed as its fallback text. Duplicate-looking names
for distinct identities are not collapsed in the renderer; main has already
deduplicated the identity. A repeated mention in answer text does not create
another list item. No inline citation markers, footnote numbers, hover popovers,
links, tooltips or new citation UI: this list is the whole treatment. Use
existing plain styling, no new colours, gradients or glows (D27); do not alter
the agent face. No interaction is needed to reveal names.

## Acceptance criteria (Given / When / Then; regression pinned)

1. **Omitted consumed input.** Given one answer consumes two distinct named
   sources, when its complete end arrives, then its `Sources` list contains both names
   once, in first-consumption order, and neither path nor ID is shown.
2. **Duplicate source.** Given one source is consumed/cited twice in an answer,
   when the complete end arrives, then it is listed once; two identities with
   the same name remain two entries.
3. **False empty state.** Given an answer consumes no sources, when its complete end
   arrives with `sources: []`, then it says `No sources read.` and has no empty
   sources list. Before the end, or if the bridge fails without an end, it does
   not assert that no sources were read.
4. **Unresolvable name hidden or leaked.** Given a consumed source has no
   resolvable display name, when the answer completes, then its entry says `Source
   name unavailable` and never reveals a raw path or ID. A failed read alone
   is not listed.
5. **HTML injection.** Given a source display name containing
   `<img src=x onerror=alert(1)>`, when rendered, then those characters appear
   as text and no image or event handler is created.
6. **Cross-answer provenance leak.** Given interleaved events from two request
   IDs, when each answer completes, then each shows only its own source list; a late
   event for an inactive request cannot change the active answer's list.
7. **Strict or missing payload silently misread.** Given the existing strict
   end-event boundary, when a complete end carries sources, then validation and
   the bridge preserve them; an unknown source-object key, absent `sources` on complete,
   `null`, or a blank display name fails validation rather than becoming `[]`.
8. **Partial answer misrepresented.** Given an error or cancellation after a
   source was consumed, when #39 retains the partial answer, then no source list
   or empty-source claim is shown; its end reason and error UI remain unchanged.

## Test plan - independent verifier, no goldens

Estimated production delta **80 LOC** (about 15 shared/bridge, 40 main, 25
renderer); estimated added test delta **140 LOC**, 1.75x production. Actual PR
reports production and all added review/verifier test LOC separately and keeps
combined test LOC at or below roughly 2x actual production LOC (D62); revise
scope/estimates before dispatch if #39's actual integration changes them. Use
existing test infrastructure and compact table-driven cases, no dependencies.
Each row names the regression; group related cases in the same test file/table.

| Layer / estimated test LOC | Table-driven rows and named regression |
| --- | --- |
| Shared + existing #39 bridge boundary / 30 | Valid empty and two-name terminal payloads survive parse/bridge; unknown source key, missing/null list, blank name rejected: **metadata stripped or missing treated as empty**. Assert #39 fields/end reason preserved. |
| Main request producer / 55 | Two identities, repeat identity, same label/different identity, unresolved name/identity, failed read, no inputs, captured path after folder switch, and no metadata on error/cancel: **wrong, duplicated, leaked or fabricated sources**. Use injected fake consumed inputs and existing #39 event sink, not a new reader. Check ordering and no path/ID in serialized event. |
| Renderer / 55 | Two names; repeated source already deduped; equal labels for distinct entries; empty vs no end; fallback; HTML-looking text; interleaved/stale IDs; no source claim on retained partial answer: **missing, duplicate, premature, injected or cross-request attribution**. Drive #39's existing fake stream; assert semantic list/text and no injected element. |

Not tested here: provider truthfulness, claim-level attribution, filesystem
alias equivalence, new retrieval, snapshot goldens, visuals/hover and packaged
end-to-end (owned by #42). The fake two-source case tests the contract and
producer bookkeeping; it does not claim a second production reader exists.
Existing #39 tests cover stream ordering, delivery, failures and lifecycle;
#40 checks their integration with terminal metadata, not a second stream.

## Out of scope and owner questions

Out of scope: #41 approvals/actions; #42 packaged e2e; retrieving or indexing
sources that do not exist; per-claim citations, links, hover, persistence,
source browsing, model output parsing, and new dependencies or goldens.

Product questions (defaults above stand until owner changes them):

- Is an answer-level list of inputs read sufficient, or should a later ticket
  provide per-claim evidence/inline citations?
- Should distinct sources with identical names eventually be disambiguated for
  users, and if so by what privacy-safe label rather than a raw path?
- Is `Source name unavailable` the desired user-facing fallback, including
  when several inputs have no resolvable identity?
