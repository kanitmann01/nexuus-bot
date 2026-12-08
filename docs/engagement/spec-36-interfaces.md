# Spec 36 - `brief:get` interfaces and semantics

Refines plan rev 4 (Task C) for issue #36. Written before the RED tests, so the
verifier can lock the contract and the builder can implement against it without
guessing. Owner decisions: D20 (deterministic main-side brief, no model), D21
(explicit update check allowed before the #55 ledger), D22 (unsigned darwin
disables install), D23 (snapshots-per-source follow-up issue).

## What the brief is

One read-only value the Desk renders on open, with no user input: what changed
in the workbook and what matters right now, plus what is waiting in the inbox.
Deterministic. No model call, no network, no writes, no new table, no
migration, no settings key. The model narrative lands later in #37/#38 and
replaces only `composeBrief`'s internals, not this contract.

## Shared types - `src/shared/brief.ts` (new)

```ts
export const briefHighlightSchema = z.object({
  kind: z.enum(['changed', 'added', 'removed']),
  id: z.string(),
  text: z.string(),
  /** Current amount, decimal integer string. Never a Number. */
  amountCents: z.string().regex(/^-?\d+$/),
  /** Signed change for `changed` rows; null otherwise. */
  deltaCents: z.string().regex(/^-?\d+$/).nullable(),
})

export const briefCountsSchema = z.object({
  added: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
})

export const briefWorkbookSchema = z.discriminatedUnion('status', [
  // No data source, or the folder has no workbook.csv yet.
  z.object({ status: z.literal('missing'), reason: z.enum(['no_data_source', 'file_missing']), expectedPath: z.string() }),
  z.object({ status: z.literal('invalid'), expectedPath: z.string() }),
  // First read ever: the snapshot was just recorded, nothing to compare against.
  z.object({ status: z.literal('no-baseline') }),
  z.object({
    status: z.literal('ok'),
    baselineCapturedAt: z.number().int().safe(),
    /** False when the oldest snapshot is younger than 24h. */
    windowCovered: z.boolean(),
    counts: briefCountsSchema,
    highlights: z.array(briefHighlightSchema).max(3),
  }),
])

export const briefInboxItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  source: z.string(),
  receivedAt: z.number().int().safe(),
})

export const briefInboxSchema = z.object({
  unreadCount: z.number().int().nonnegative(),
  items: z.array(briefInboxItemSchema).max(3),
})

export const briefSchema = z.object({
  /** Epoch ms, produced in main. The renderer never supplies a clock. */
  generatedAt: z.number().int().safe(),
  workbook: briefWorkbookSchema,
  inbox: briefInboxSchema,
})
export type Brief = z.infer<typeof briefSchema>
```

`src/shared/ipc-contract.ts` gains only:

```ts
export const briefGetRequestSchema = z.strictObject({})
export const briefIpcResultSchema = ipcResultSchema(briefSchema)
export type BriefIpcResult = z.infer<typeof briefIpcResultSchema>
```

placed above the updater block. `IPC_CHANNELS.briefGet = 'brief:get'`.

## Composer - `src/main/brief/compose-brief.ts` (new)

Pure function, no fs/db/clock access of its own:

```ts
export interface ComposeBriefInput {
  /** The delta result, or the typed error readWorkbookDelta threw. */
  workbook:
    | { ok: true; result: WorkbookDeltaResult }
    | { ok: false; code: WorkbookDeltaErrorCode }
  inbox: readonly InboxItem[]
  /** The resolved data source path, for the first-look card. */
  dataSourcePath: string
  now: number
}

export const composeBrief = (input: ComposeBriefInput): Brief
```

Rules:

- `missing`: `code` is `no_data_source` or `file_missing`; `expectedPath` is
  `join(dataSourcePath, 'workbook.csv')`.
- `invalid`: `code === 'invalid_csv'`.
- `no-baseline`: delta status `no-baseline`.
- `ok`: counts from the delta; `baselineCapturedAt` and `windowCovered` passed
  through from the delta result.
- Highlights: rank `changed` rows by `|deltaCents|` descending, then `added`
  by `|amountCents|` descending, then `removed` by `|amountCents|` descending.
  Absolute values use `BigInt`, never `Number`. Ties break by `id` ascending so
  the output is stable. Keep the top 3 overall.
- Inbox: `unreadCount` counts `read === false`; `items` are the 3 newest unread
  by `receivedAt` descending (ties by `id` ascending).
- The brief never throws for a workbook problem: an unreadable workbook becomes
  a section state so the inbox section still renders. Only unexpected
  exceptions reach the IPC guard.

## Main wiring - `src/main/ipc.ts`, `src/main/index.ts`

- `IpcHandlerOptions` gains `readBrief: () => Brief`.
- `handleBriefRequest` validates `briefGetRequestSchema` (strict: `{}` only),
  checks the sender with the existing helper, returns
  `{ ok: true, data: readBrief() }`, and is wrapped by `guardIpcHandler`.
- `compose-brief.ts` also exports the glue that turns the service's typed error
  into a section state, so it is testable without Electron:

```ts
/** Runs the read; WorkbookDeltaError becomes { ok: false, code }, anything else rethrows. */
export const captureWorkbook = (read: () => WorkbookDeltaResult): ComposeBriefInput['workbook']
```

- `src/main/index.ts` wires it with one `Date.now()` per request:

```ts
readBrief: () => {
  const now = Date.now()
  const dataSourcePath = dataSource.get().path
  return composeBrief({
    workbook: captureWorkbook(() => readWorkbookDelta({ db: opened, dataSourcePath, now })),
    inbox: listInboxItems(opened),
    dataSourcePath,
    now,
  })
}
```

`readWorkbookDelta` keeps taking an injected `now`, so `windowCovered: true` is
reachable in unit tests only. No clock-override env var, no test hook in the
packaged app.

## Preload and renderer

- `src/preload/index.ts`: `getBrief: () => ipcRenderer.invoke(IPC_CHANNELS.briefGet, {})`.
- `src/shared/desk-api.ts`: `getBrief(): Promise<BriefIpcResult>`.
- `src/renderer/src/desk-view.tsx` (new) exports `DeskView(): JSX.Element` with
  no props. It calls `window.desk.getBrief()` once on mount (an effect that is
  safe under `<StrictMode>`'s double invocation) and again on Retry. `App.tsx`
  renders `<DeskView />` for `active === 'desk'`, in a branch inserted **before**
  the inbox branch. The root is `<section aria-label="Opening brief">`.

`data-brief-state` on the root element, one value per rendered state:

| value | condition |
| --- | --- |
| `loading` | request in flight (rendered with `role="status"`) |
| `error` | envelope error (shows `data-error-code` and a Retry button) |
| `first-look-missing` | `workbook.status === 'missing'` |
| `invalid` | `workbook.status === 'invalid'` |
| `no-baseline` | `workbook.status === 'no-baseline'` |
| `ok-empty-covered` | `ok`, zero counts, `windowCovered` |
| `ok-empty-uncovered` | `ok`, zero counts, not covered |
| `ok-changes-covered` | `ok`, non-zero counts, covered |
| `ok-changes-uncovered` | `ok`, non-zero counts, not covered |

Copy rules (empty and covered are independent - the first read of every later
open returns `ok`, empty, uncovered, so "nothing changed in 24 hours" would be
false). **Pinned strings** (tests assert these substrings; the rest of the
wording is the builder's):

| state | must contain |
| --- | --- |
| `first-look-missing` | the `expectedPath` text (ends in `workbook.csv`) and the header `id,text,amount_cents,updated_at`; **no** folder picker or `<button>` that changes the data source |
| `invalid` | `could not be read` and the header `id,text,amount_cents,updated_at` |
| `no-baseline` | `First look` |
| `ok-empty-covered` | `Nothing changed in the last 24 hours` |
| `ok-empty-uncovered` | `Nothing changed since {timestamp}` |
| `ok-changes-covered` | `In the last 24 hours`, then `{n} added`, `{n} changed`, `{n} removed` |
| `ok-changes-uncovered` | `Since {timestamp}`, `less than 24 hours`, then the same three count phrases |
| every non-loading, non-error state | `{unreadCount} unread` and each inbox item's title and source |
| `error` | `data-error-code` on the root, a button named `Retry` |

`{timestamp}` is `new Intl.DateTimeFormat(undefined, { dateStyle: 'short',
timeStyle: 'short' }).format(baselineCapturedAt)`; tests compute the expectation
with the same call (it is locale-dependent).

**Money** is rendered from the decimal string with manual digit grouping: no
`Number`, no `parseFloat`, no `toLocaleString` on a number. Format: optional
leading `-`, comma thousands groups, a dot, exactly two fraction digits, no
currency symbol (the workbook carries none). `"-12345678901234567890"` renders
as `-123,456,789,012,345,678.90`; `"5"` as `0.05`; `"-5"` as `-0.05`; `"100"` as
`1.00`; `"0"` as `0.00`. A `changed` highlight also shows its signed
`deltaCents` with an explicit `+` for positive values (`+1.50`, `-0.25`).

Highlights render in the order received (the composer already ranked them).

## Tests the verifier writes first (RED)

1. `src/shared/brief.test.ts`: schema accepts each variant; rejects unknown keys,
   bad `amountCents`, `highlights.length > 3`, negative counts.
2. `src/main/brief/compose-brief.test.ts`: every state; BigInt ranking with
   deltas beyond `Number.MAX_SAFE_INTEGER`; stable tie-break; top-3 cap spanning
   changed/added/removed; inbox newest-3 and `unreadCount`; workbook error still
   yields the inbox section; `captureWorkbook` maps each `WorkbookDeltaError`
   code to `{ ok: false, code }`, passes a result through, and rethrows any
   other error.
3. `src/main/brief-ipc.test.ts`: strict `{}` payload, sender validation,
   `INTERNAL` on unexpected throw.
4. `src/renderer/src/desk-view.test.tsx`: all nine `data-brief-state` values from
   a fake `window.desk`, one render inside `<StrictMode>`, the big-money case, and
   Retry re-invoking `getBrief`.
5. `e2e/brief.spec.ts` (packaged, one `--user-data-dir`, three launches):
   - L1 fresh install: fill the AI key, enter the desk, assert
     `data-brief-state="first-look-missing"`.
   - write `<userData>/data/workbook.csv` (v1), relaunch: the desk is reached
     with no input and shows `no-baseline`.
   - write v2 (one added, one changed, one removed), relaunch: assert
     `ok-changes-uncovered`, the phrases `1 added`, `1 changed`, `1 removed`, and
     the highlight order (changed, added, removed). Ranking by magnitude is a
     unit-test concern.

`windowCovered: true` stays a unit-test concern.

## Answers to verifier questions (binding, from `verifier-36-tests`, commit 9f8164b)

Where the spec was silent the verifier pinned the least-committal behaviour.
These answers close the gaps; the tests stay the contract where they are
stricter.

1. **Unknown keys.** All brief schemas are `z.strictObject`, so an accidental
   extra field (for example an inbox `body`) fails the outgoing parse instead of
   leaking. The tests pin strictness only for `briefGetRequestSchema`; strict
   everywhere else is still compatible.
2. **`changed` highlight.** `text` and `amountCents` are the **after** row (what
   it is now); `deltaCents` is `after - before` as a BigInt decimal string.
   `added` and `removed` highlights use the row's own `text` and `amountCents`
   with `deltaCents: null`.
3. **Zero delta.** A `changed` row whose delta is `"0"` (text-only change) ranks
   last among `changed` rows (ties by `id`) and renders without a delta chip.
4. **Bridge rejection.** `getBrief()` rejecting shows the `error` state with
   `data-error-code="INTERNAL"` and a Retry button (the existing
   `use-ipc-result` pattern).
5. **`ok` with a null baseline.** `baselineCapturedAt` is nullable in the delta
   type but never null for `status: 'ok'`. A null there is an invariant
   violation: throw an `Error` and let the guard return `INTERNAL`. Do not
   coerce it.
6. **StrictMode.** One or two `getBrief()` calls are both acceptable. The effect
   must ignore a stale response (cleanup flag) and log no console error. In the
   real backend the second call returns `ok-empty-uncovered`, because the first
   read recorded the snapshot; that is why the copy keys on two independent
   fields.
7. **Zero unread.** An empty inbox renders `0 unread`.
8. **Heading and alerts.** `DeskView` renders no `<h1>` (`App.tsx` owns it and the
   e2e specs select `heading level 1`). `role="alert"` is for the `error` state
   only; `first-look-missing` must never use it (`smoke.spec.ts` asserts zero
   alerts on a fresh profile). `invalid` and the other informational states use
   no alert role.
9. **Inbox items** carry exactly `id`, `title`, `source`, `receivedAt`.

## Standing constraint (D27): the agent face stays

The owner keeps the v0.1.2 icon and the agent's personality (the two-eyed face
with its presets and moods). The face is a separate ticket (#106). Until it
lands, new UI must not remove, replace or restyle the rail brand mark, must not
add new gradients, glows or colour values (reuse the shell's existing class strings;
#106 moves them to semantic tokens), and
should leave room in the layout for a face (the brand row holds it first, before
the wordmark). `DeskView` stays plain and decoration-free for that reason.
