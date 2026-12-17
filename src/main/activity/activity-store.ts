import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseHandle } from '../database/database'

/**
 * The one activity trail: a read model over the stores that already record
 * what happened (model_calls metadata, feedback_events decisions) plus the
 * activity_events rows for kinds that left no trace (file reads, mail polls
 * and filings, settings saves, secret name-only events, tool refusals, agent
 * passes, memory changes). Action receipts are deliberately not read here:
 * feedback is the decision source, so one press shows once. Memory rows are
 * likewise represented once, by their change events, never by their content.
 */

/** The stable, small bucket set the trail groups by. */
export const ACTIVITY_KINDS = [
  'Decision',
  'Memory',
  'Model call',
  'File',
  'Mail',
  'Settings',
  'Agent',
] as const
export type ActivityKind = (typeof ACTIVITY_KINDS)[number]

/** Retention: the newest rows kept, on open and on insert. */
export const ACTIVITY_RETENTION_ROWS = 10_000

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200
const MAX_TARGET = 200
const MAX_SHORT = 64
const MAX_DETAIL = 200

export interface ActivityEventInput {
  readonly kind: ActivityKind
  readonly action: string
  readonly target: string
  readonly status: string
  readonly detailCode?: string | undefined
  readonly routine?: boolean | undefined
  readonly modelCallId?: string | undefined
  readonly ts?: number | undefined
}

export interface ActivityRecorder {
  record(event: ActivityEventInput): void
}

export interface ActivityEntry {
  readonly id: string
  readonly ts: number
  readonly kind: ActivityKind
  readonly action: string
  readonly target: string
  readonly status: string
  readonly detailCode: string | null
  readonly routine: boolean
  readonly modelCallId: string | null
  readonly modelOrPurpose: string | null
  readonly durationMs: number | null
  readonly requestBytes: number | null
  readonly responseBytes: number | null
}

export interface ActivityListQuery {
  readonly kind?: ActivityKind | undefined
  readonly search?: string | undefined
  readonly showRoutine?: boolean | undefined
  readonly offset?: number | undefined
  readonly limit?: number | undefined
}

export interface ActivityListResult {
  readonly rows: ActivityEntry[]
  readonly total: number
  readonly routineHidden: number
  readonly counts: readonly { readonly kind: ActivityKind; readonly count: number }[]
}

type Sqlite = Pick<DatabaseHandle, 'sqlite'>['sqlite']

/** Control characters never belong in a recorded field; runs of them collapse to one space. */
const clean = (value: string, max: number): string =>
  value
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, max)

/**
 * A target is a display name or an id, never a path. Order matters: strip
 * control characters first, then keep only the final path segment, then cap
 * at MAX_TARGET (capping first could cut a path mid-segment and keep a
 * directory fragment). A drive-relative remnant (`C:secret.txt`, a drive
 * letter and colon followed by a non-separator) loses its drive prefix, so
 * the recorded name is just `secret.txt`.
 */
const cleanTarget = (value: string): string => {
  const stripped = value
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
  const parts = stripped.split(/[\\/]/).filter((part) => part.trim().length > 0)
  const last = parts.length > 0 ? (parts[parts.length - 1] as string) : stripped
  return last
    .replace(/^[A-Za-z]:(?![\\/])/, '')
    .trim()
    .slice(0, MAX_TARGET)
}

const DIGEST_LENGTH = 16
const activityDigest = (value: string): string =>
  createHash('sha256').update(value).digest('hex').slice(0, DIGEST_LENGTH)

/** An opaque thread id: the thread key is a subject line, so only a digest may be recorded. */
export const hashedThreadId = activityDigest

// Only this write path supplies the version in a separate field; arbitrary
// provider UIDs (including those that look like a digest) never supply it.
const CHECK_PREFIX = 'calendar-v1:'
export const calendarCheckReceipt = (uid: string, idx: number) => ({
  target: `calendar:${activityDigest(`calendar:${uid}`)}`,
  detailCode: `${CHECK_PREFIX}idx:${idx}`,
})

/** Keep the newest `cap` activity rows; older rows go, on open and after an insert. */
export const pruneActivity = (sqlite: Sqlite, cap = ACTIVITY_RETENTION_ROWS): void => {
  sqlite
    .prepare(
      `DELETE FROM activity_events WHERE id NOT IN (
        SELECT id FROM activity_events ORDER BY ts DESC, rowid DESC LIMIT ?
      )`,
    )
    .run(cap)
}

const hasTable = (sqlite: Sqlite, name: string): boolean =>
  sqlite
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) !== undefined

const insertActivity = (sqlite: Sqlite, event: ActivityEventInput): void => {
  sqlite
    .prepare(
      `INSERT INTO activity_events (id, ts, kind, action, target, status, detail_code, routine, model_call_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      randomUUID(),
      Math.trunc(event.ts ?? Date.now()),
      event.kind,
      clean(event.action, MAX_SHORT),
      cleanTarget(event.target),
      clean(event.status, MAX_SHORT),
      event.detailCode === undefined ? null : clean(event.detailCode, MAX_DETAIL),
      event.routine ? 1 : 0,
      event.modelCallId === undefined ? null : clean(event.modelCallId, MAX_TARGET),
    )
}

/**
 * The recorder main passes to write points. It never throws: a failed insert
 * (including a missing table) is logged to the main console only, so logging
 * can never fail or roll back the action that triggered it. Callers record
 * after the action's own transaction, never inside it.
 */
export const createActivityRecorder = (
  input: { readonly database?: Pick<DatabaseHandle, 'sqlite'> | undefined } | undefined,
): ActivityRecorder => {
  const sqlite = input?.database?.sqlite
  return {
    record(event) {
      if (!sqlite) return
      try {
        insertActivity(sqlite, event)
        pruneActivity(sqlite)
      } catch (error) {
        console.error('Failed to record activity', error)
      }
    },
  }
}

/** Record from a place that only holds a recorder; a throwing recorder still records nothing fatal. */
export const recordSafely = (
  recorder: ActivityRecorder | undefined,
  event: ActivityEventInput,
): void => {
  if (!recorder) return
  try {
    recorder.record(event)
  } catch (error) {
    console.error('Failed to record activity', error)
  }
}

interface UnionRow {
  readonly id: string
  readonly ts: number
  readonly kind: string
  readonly action: string
  readonly target: string
  readonly status: string
  readonly detailCode: string | null
  readonly routine: number
  readonly modelCallId: string | null
  readonly modelOrPurpose: string | null
  readonly durationMs: number | null
  readonly requestBytes: number | null
  readonly responseBytes: number | null
  readonly ord: number
}

/**
 * The union read model. Only metadata columns are selected: model call text,
 * memory content, mail subjects and bodies are never read here, so search
 * cannot find them either. A source whose table is absent (an older database
 * before its migration, a partial test double) contributes no rows.
 *
 * Decision targets are masked in SQL (search runs on the masked target, so a
 * legacy row cannot leak through search either): text-bearing actions
 * (commitment.add text, mail.send/mail.reply content JSON) show their
 * proposal id; a legacy mail-thread item id (which embeds the subject) shows
 * a legacy marker plus proposal-id prefix. New rows store digests (ask
 * service), which pass through untouched. Plain ids show as themselves.
 */
const DECISION_TARGET = `CASE
    WHEN action IN ('commitment.add', 'mail.send', 'mail.reply') THEN proposal_id
    WHEN action IN ('inbox.mark_read', 'mail.file') AND item_id LIKE 'mail-thread:%'
      THEN 'mail-thread:legacy-' || substr(proposal_id, 1, 8)
    ELSE item_id
  END`

// A legacy raw UID and an untagged digest cannot be distinguished safely.
// Show neither, including to search and CSV. The public detail stays "idx:n".
const CHECK_DETAIL = `e.detail_code GLOB '${CHECK_PREFIX}idx:[0-4]'`
const EVENT_TARGET = `CASE
    WHEN e.action <> 'commitment-check' THEN e.target
    WHEN ${CHECK_DETAIL} AND e.target GLOB 'calendar:${'[0-9a-f]'.repeat(DIGEST_LENGTH)}' THEN e.target
    ELSE 'calendar:legacy-' || substr(e.id, 1, 8)
  END`
const EVENT_DETAIL = `CASE
    WHEN e.action <> 'commitment-check' OR e.detail_code GLOB 'idx:[0-4]' THEN e.detail_code
    WHEN ${CHECK_DETAIL} THEN substr(e.detail_code, ${CHECK_PREFIX.length + 1})
    ELSE NULL
  END`

const trailSql = (sqlite: Sqlite): string | null => {
  const parts: string[] = []
  const hasModelCalls = hasTable(sqlite, 'model_calls')
  if (hasModelCalls)
    parts.push(
      `SELECT 'model:' || id AS id, started_at AS ts, 'Model call' AS kind, 'call' AS action,
        endpoint AS target, outcome AS status, NULL AS detailCode, 0 AS routine, id AS modelCallId,
        purpose AS modelOrPurpose, duration_ms AS durationMs, request_bytes AS requestBytes,
        response_bytes AS responseBytes, rowid AS ord FROM model_calls`,
    )
  if (hasTable(sqlite, 'feedback_events'))
    parts.push(
      `SELECT 'decision:' || id AS id, created_at AS ts, 'Decision' AS kind, action,
        ${DECISION_TARGET} AS target, kind AS status, NULL AS detailCode, 0 AS routine,
        NULL AS modelCallId,
        NULL AS modelOrPurpose, NULL AS durationMs, NULL AS requestBytes, NULL AS responseBytes,
        rowid AS ord FROM feedback_events`,
    )
  if (hasTable(sqlite, 'activity_events'))
    parts.push(
      hasModelCalls
        ? `SELECT 'event:' || e.id AS id, e.ts, e.kind, e.action, ${EVENT_TARGET} AS target, e.status,
        ${EVENT_DETAIL} AS detailCode, e.routine, e.model_call_id AS modelCallId,
        c.purpose AS modelOrPurpose, NULL AS durationMs, NULL AS requestBytes, NULL AS responseBytes,
        e.rowid AS ord FROM activity_events e
        LEFT JOIN model_calls c ON c.id = e.model_call_id`
        : `SELECT 'event:' || e.id AS id, e.ts, e.kind, e.action, ${EVENT_TARGET} AS target, e.status,
        ${EVENT_DETAIL} AS detailCode, e.routine, e.model_call_id AS modelCallId,
        NULL AS modelOrPurpose, NULL AS durationMs, NULL AS requestBytes, NULL AS responseBytes,
        e.rowid AS ord FROM activity_events e`,
    )
  return parts.length > 0 ? parts.join(' UNION ALL ') : null
}

const likePattern = (search: string): string => `%${search.replace(/[!%_]/g, '!$&')}%`

const searchClause = `(
  action LIKE ? ESCAPE '!' OR target LIKE ? ESCAPE '!' OR status LIKE ? ESCAPE '!'
  OR detailCode LIKE ? ESCAPE '!' OR modelOrPurpose LIKE ? ESCAPE '!' OR kind LIKE ? ESCAPE '!'
)`

interface TrailFilters {
  readonly kind?: ActivityKind | undefined
  readonly search?: string | undefined
  readonly showRoutine?: boolean | undefined
}

const filteredSql = (
  sqlite: Sqlite,
  filters: TrailFilters,
  withKind: boolean,
  withRoutine: boolean,
): { readonly sql: string; readonly params: unknown[] } | null => {
  const trail = trailSql(sqlite)
  if (!trail) return null
  const clauses: string[] = []
  const params: unknown[] = []
  if (withKind && filters.kind) {
    clauses.push('kind = ?')
    params.push(filters.kind)
  }
  if (withRoutine && !filters.showRoutine) {
    clauses.push('routine = 0')
  }
  const search = filters.search?.trim()
  if (search) {
    clauses.push(searchClause)
    params.push(...Array.from({ length: 6 }, () => likePattern(search)))
  }
  const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : ''
  return { sql: `SELECT * FROM (${trail})${where}`, params }
}

const toEntry = (row: UnionRow): ActivityEntry => ({
  id: row.id,
  ts: row.ts,
  kind: row.kind as ActivityKind,
  action: row.action,
  target: row.target,
  status: row.status,
  detailCode: row.detailCode,
  routine: row.routine !== 0,
  modelCallId: row.modelCallId,
  modelOrPurpose: row.modelOrPurpose,
  durationMs: row.durationMs,
  requestBytes: row.requestBytes,
  responseBytes: row.responseBytes,
})

/** One bounded, newest-first page of the trail, with honest kind counts and hidden-routine count. */
export const listActivity = (sqlite: Sqlite, query: ActivityListQuery = {}): ActivityListResult => {
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(query.limit ?? DEFAULT_LIMIT)))
  const offset = Math.max(0, Math.trunc(query.offset ?? 0))

  // Counts follow the same routine visibility as the page (but every kind,
  // before the kind filter), so a chip count always matches its visible list.
  const counted = filteredSql(sqlite, query, false, true)
  const counts: { kind: ActivityKind; count: number }[] = []
  let total = 0
  if (counted) {
    const rows = sqlite
      .prepare(`SELECT kind, count(*) AS count FROM (${counted.sql}) GROUP BY kind`)
      .all(...counted.params) as { readonly kind: string; readonly count: number }[]
    for (const row of rows) {
      counts.push({ kind: row.kind as ActivityKind, count: row.count })
      total += row.count
    }
  }

  // Routine rows matching the same kind and search, so the hidden count is honest.
  const routineQuery = filteredSql(sqlite, { ...query, showRoutine: true }, true, false)
  let routineHidden = 0
  if (routineQuery && !query.showRoutine) {
    const row = sqlite
      .prepare(`SELECT count(*) AS count FROM (${routineQuery.sql}) WHERE routine != 0`)
      .get(...routineQuery.params) as { readonly count: number }
    routineHidden = row.count
  }

  const page = filteredSql(sqlite, query, true, true)
  const rows: ActivityEntry[] = page
    ? (
        sqlite
          .prepare(`${page.sql} ORDER BY ts DESC, ord DESC, id DESC LIMIT ? OFFSET ?`)
          .all(...page.params, limit, offset) as UnionRow[]
      ).map(toEntry)
    : []

  // The visible total follows the kind filter AND the routine visibility, exactly like the page.
  const visible = filteredSql(sqlite, query, true, true)
  let visibleTotal = total
  if (visible) {
    const row = sqlite
      .prepare(`SELECT count(*) AS count FROM (${visible.sql})`)
      .get(...visible.params) as { readonly count: number }
    visibleTotal = row.count
  }

  return { rows, total: visibleTotal, routineHidden, counts }
}

/** Every row matching the export filters, newest first, bounded by the retention cap. */
export const listActivityForExport = (
  sqlite: Sqlite,
  query: TrailFilters,
): readonly ActivityEntry[] => {
  const page = filteredSql(sqlite, query, true, true)
  if (!page) return []
  return (
    sqlite
      .prepare(`${page.sql} ORDER BY ts DESC, ord DESC, id DESC LIMIT ?`)
      .all(...page.params, ACTIVITY_RETENTION_ROWS) as UnionRow[]
  ).map(toEntry)
}

const FORMULA_PREFIXES = new Set(['=', '+', '-', '@', '\t', '\r', '\n'])

/**
 * One CSV cell: RFC 4180 quoting (double the quotes, quote when the cell holds
 * a comma, quote or line break) plus spreadsheet formula-injection escaping
 * (a leading =, +, -, @, tab or CR is neutralised with a leading apostrophe,
 * including when spaces precede the formula character).
 */
export const csvCell = (value: string): string => {
  const trimmed = value.replace(/^[ \u00a0]+/, '')
  let cell = value
  const first = trimmed[0]
  if (first !== undefined && FORMULA_PREFIXES.has(first)) cell = `'${cell}`
  return /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell
}

export const CSV_HEADER = 'timestamp,kind,action,target,outcome,model/purpose'

const csvRow = (entry: ActivityEntry): string =>
  [
    new Date(entry.ts).toISOString(),
    entry.kind,
    entry.action,
    entry.target,
    entry.status,
    entry.modelOrPurpose ?? '',
  ]
    .map(csvCell)
    .join(',')

/** The fixed-column CSV document: metadata only, CRLF lines, formula-safe cells. */
export const buildActivityCsv = (rows: readonly ActivityEntry[]): string =>
  `${[CSV_HEADER, ...rows.map(csvRow)].join('\r\n')}\r\n`
