# #35 interface spec (orchestrator, resolves builder's questions; refines D7)

Workflow (TDD with independent tests): `verifier` writes tests FIRST from this spec (RED, committed locally on `ticket/35-workbook-delta`), `builder` implements until they pass (builder never edits those tests), `verifier` re-runs and reviews. Reason: builder role forbids writing tests; verifier is a different vendor.

## Semantics
- A snapshot = full set of workbook rows at `capturedAt` (UTC epoch ms). **State at time T = newest snapshot with `capturedAt <= T`.**
- The delta = diff(state at `now - 86_400_000`, current rows). The 24h window is applied through baseline selection, never via row timestamps. Row `updated_at` is ordinary data: a change to it makes a row "changed".
- Removed rows = in baseline, absent now. Added = absent in baseline, present now. Changed = same id, any non-id field differs (exact string equality of normalized fields).
- Baseline selection `selectBaseline(snapshots, now)`: newest snapshot with `capturedAt <= now - 86_400_000` => `windowCovered: true`. If none but snapshots exist => the OLDEST snapshot, `windowCovered: false`. If no snapshots => `snapshot: null`.
- No prior baseline (no snapshots at all): service stores current rows as the first snapshot and returns `status: "no-baseline"` with an empty delta (never reports everything as "added").
- Capture: `saveSnapshotIfChanged` stores a new snapshot only if rows differ from the newest stored snapshot (or none exists). Same capturedAt as an existing snapshot is rejected/ignored deterministically (document which).
- Retention (`pruneSnapshots(db, now)`): keep the baseline snapshot for `now` (per selectBaseline) and every snapshot newer than it; delete older ones. Never delete the only snapshot.

## Types (`src/shared/workbook.ts`, zod schemas + inferred types)
```
WorkbookRow = { id: string; text: string; amountCents: string /* /^-?\d+$/, may exceed 2^53 */; updatedAt: string /* ISO-8601 UTC, ends with Z */ }
Snapshot = { capturedAt: number; rows: WorkbookRow[] }
RowChange = { before: WorkbookRow; after: WorkbookRow }
WorkbookDelta = { added: WorkbookRow[]; removed: WorkbookRow[]; changed: RowChange[] }  // each sorted by id, code-point order (not locale, not bare .sort())
WorkbookDeltaResult = { status: "no-baseline" | "ok"; baselineCapturedAt: number | null; windowCovered: boolean; delta: WorkbookDelta }
```
## Modules / signatures
- `src/main/workbook/csv-workbook.ts`: `parseWorkbookCsv(text: string): WorkbookRow[]`. Header exactly `id,text,amount_cents,updated_at`; RFC-4180 quoting (commas, quotes, newlines in text); BOM tolerated; CRLF/LF; unicode preserved; throws a typed `WorkbookParseError` (class with `code`) for: missing/extra header columns, duplicate ids, non-integer amount, non-UTC/invalid timestamp, empty id. Never converts amount via `Number`.
- `src/main/workbook/delta.ts`: `computeDelta(baseline: WorkbookRow[], current: WorkbookRow[]): WorkbookDelta` (pure); `selectBaseline(snapshots: Snapshot[], now: number): { snapshot: Snapshot | null; windowCovered: boolean }` (pure; does not mutate input, any input order).
- `src/main/database/workbook-snapshot-repository.ts` (+ Drizzle table `workbook_snapshots` in `schema.ts`, migration generated with `pnpm db:generate`; rows stored as JSON text): `saveSnapshotIfChanged(db, capturedAt, rows): boolean`, `listSnapshots(db): Snapshot[]`, `pruneSnapshots(db, now): number`. Same `db` handle type as `inbox-repository.ts`.
- `src/main/workbook/workbook-delta-service.ts`: `readWorkbookDelta(deps: { db; dataSourcePath: string | null; now: number }): WorkbookDeltaResult`. Reads `<dataSourcePath>/workbook.csv`; captures a snapshot, prunes, selects baseline, computes delta. Typed errors (codes) when no data source is set, file missing, or CSV invalid.
- IPC: channel `workbook:delta` (`IPC_CHANNELS.workbookDelta`), request `{}` (strict), result `WorkbookDeltaResult` in the existing `{ok,data|error}` envelope; desk API method `getWorkbookDelta()`; handler in `src/main/ipc.ts` with sender validation; `now` is supplied by main (`Date.now()`), never by the renderer.
- Fixtures: `src/main/workbook/__fixtures__/sample/workbook.csv` (synthetic only) + committed expected JSON for the integration test.
