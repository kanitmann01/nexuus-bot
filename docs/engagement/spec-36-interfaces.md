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
- `src/main/index.ts` wires it with one `Date.now()` per request:

```ts
readBrief: () => {
  const now = Date.now()
  const dataSourcePath = dataSource.get().path
  return composeBrief({
    workbook: readWorkbookOrError({ db: opened, dataSourcePath, now }),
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
- `src/renderer/src/desk-view.tsx` (new) consumes `window.desk.getBrief()` in one
  effect, renders inside the `active === 'desk'` branch of `App.tsx` (inserted
  before the inbox branch).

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
false):

- `first-look-missing`: informational first-look card. Shows the resolved
  `expectedPath` and the expected header. **No folder picker** - Arrival and
  Settings own the data source, and switching folders while snapshots exist
  produces the all-removed/all-added artifact tracked in D23.
- `invalid`: "The workbook could not be read" plus the expected header
  `id,text,amount_cents,updated_at`.
- `no-baseline`: "First look - the first snapshot is recorded. Changes appear
  after 24 hours."
- `ok-empty-covered`: "Nothing changed in the last 24 hours."
- `ok-empty-uncovered`: "Nothing changed since {baselineCapturedAt}."
- `ok-changes-covered`: "Since yesterday" + counts + highlights.
- `ok-changes-uncovered`: "Since {baselineCapturedAt} (less than 24 hours)" +
  counts + highlights.

Timestamps render as date + time with `Intl.DateTimeFormat` (`dateStyle:
'short'`, `timeStyle: 'short'`). Money renders from the string with manual
digit grouping: no `Number`, no `parseFloat`, no `toLocaleString` on a number.
A test asserts `-12345678901234567890` renders without precision loss.

Inbox section renders `unreadCount` and up to 3 items (title, source, time).

## Tests the verifier writes first (RED)

1. `src/shared/brief.test.ts`: schema accepts each variant; rejects unknown keys,
   bad `amountCents`, `highlights.length > 3`, negative counts.
2. `src/main/brief/compose-brief.test.ts`: every state; BigInt ranking with
   deltas beyond `Number.MAX_SAFE_INTEGER`; stable tie-break; top-3 cap spanning
   changed/added/removed; inbox newest-3 and `unreadCount`; workbook error still
   yields the inbox section.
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
     `ok-changes-uncovered`, counts 1/1/1, and that the top highlight is the
     largest `|deltaCents|`.

`windowCovered: true` stays a unit-test concern.
