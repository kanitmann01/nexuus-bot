// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ACTIVITY_RETENTION_ROWS,
  type ActivityRecorder,
  buildActivityCsv,
  createActivityRecorder,
  csvCell,
  hashedThreadId,
  listActivity,
  listActivityForExport,
  pruneActivity,
  recordSafely,
} from './activity-store'

const databases: Database.Database[] = []

/** The migrated trail tables the read model unions, plus the stores it must never leak. */
const trailDatabase = (): Database.Database => {
  const sqlite = new Database(':memory:')
  databases.push(sqlite)
  sqlite.exec(`
    CREATE TABLE model_calls (id TEXT PRIMARY KEY, endpoint TEXT, started_at INTEGER, purpose TEXT,
      outcome TEXT, duration_ms INTEGER, request_bytes INTEGER, response_bytes INTEGER,
      request_text TEXT, response_text TEXT, request_truncated INTEGER NOT NULL DEFAULT 0,
      response_truncated INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE feedback_events (id TEXT PRIMARY KEY, kind TEXT, action TEXT, item_id TEXT,
      proposal_id TEXT, created_at INTEGER);
    CREATE TABLE action_receipts (proposal_id TEXT PRIMARY KEY, item_id TEXT, executed_at INTEGER);
    CREATE TABLE memories (id TEXT PRIMARY KEY, kind TEXT, content TEXT, reason TEXT, evidence TEXT,
      status TEXT, superseded_by TEXT, created_at INTEGER, updated_at INTEGER);
    CREATE TABLE inbox_items (id TEXT, title TEXT, body TEXT, source TEXT, received_at INTEGER, read INTEGER);
    CREATE TABLE activity_events (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, kind TEXT NOT NULL,
      action TEXT NOT NULL, target TEXT NOT NULL, status TEXT NOT NULL, detail_code TEXT,
      routine INTEGER NOT NULL DEFAULT 0, model_call_id TEXT);
  `)
  return sqlite
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const sqlite of databases.splice(0)) sqlite.close()
})

const recorderFor = (sqlite: Database.Database): ActivityRecorder =>
  createActivityRecorder({ database: { sqlite } as never })

describe('listActivity read model', () => {
  // pins: one press shows once, as the feedback decision, never also as its receipt
  it('shows a feedback decision once and never its action receipt', () => {
    const sqlite = trailDatabase()
    sqlite
      .prepare('INSERT INTO feedback_events VALUES (?, ?, ?, ?, ?, ?)')
      .run('fb-1', 'accepted', 'mark-read', 'item-9', 'prop-1', 100)
    sqlite.prepare('INSERT INTO action_receipts VALUES (?, ?, ?)').run('prop-1', 'item-9', 101)
    const result = listActivity(sqlite)
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]).toMatchObject({
      kind: 'Decision',
      action: 'mark-read',
      target: 'item-9',
      status: 'accepted',
    })
  })

  // pins: model calls contribute metadata only, and their purpose rides along
  it('lists model calls with purpose and outcome, newest first', () => {
    const sqlite = trailDatabase()
    const insert = sqlite.prepare(
      `INSERT INTO model_calls (id, endpoint, started_at, purpose, outcome, duration_ms,
         request_bytes, response_bytes, request_text, response_text)
       VALUES (?, 'https://example.test', ?, 'ask', 'complete', 5, 10, 20, ?, ?)`,
    )
    insert.run('call-1', 10, 'SENTINEL-REQUEST', 'SENTINEL-RESPONSE')
    insert.run('call-2', 20, 'other request', 'other response')
    const result = listActivity(sqlite)
    expect(result.rows.map((row) => row.modelCallId)).toEqual(['call-2', 'call-1'])
    expect(result.rows[0]).toMatchObject({
      kind: 'Model call',
      target: 'https://example.test',
      status: 'complete',
      modelOrPurpose: 'ask',
      routine: false,
    })
    expect(JSON.stringify(result)).not.toContain('SENTINEL')
  })

  // pins: routine rows hide by default, the hidden count is honest, and the toggle reveals them
  it('hides routine rows by default with a count and reveals them on request', () => {
    const sqlite = trailDatabase()
    const record = recorderFor(sqlite)
    record.record({
      kind: 'Mail',
      action: 'poll',
      target: 'mail folder',
      status: 'watching',
      routine: true,
      ts: 5,
    })
    record.record({ kind: 'Settings', action: 'set', target: 'theme', status: 'saved', ts: 6 })
    const hidden = listActivity(sqlite)
    expect(hidden.rows.map((row) => row.action)).toEqual(['set'])
    expect(hidden.routineHidden).toBe(1)
    const shown = listActivity(sqlite, { showRoutine: true })
    expect(shown.rows.map((row) => row.action)).toEqual(['set', 'poll'])
    expect(shown.routineHidden).toBe(0)
  })

  // pins: kind counts cover every bucket present, before the kind filter is applied
  it('counts rows per kind for the chips', () => {
    const sqlite = trailDatabase()
    const record = recorderFor(sqlite)
    record.record({ kind: 'File', action: 'read', target: 'plan.csv', status: 'ok', ts: 1 })
    record.record({ kind: 'File', action: 'read', target: 'plan.csv', status: 'ok', ts: 2 })
    record.record({ kind: 'Mail', action: 'handled', target: 'abc', status: 'ok', ts: 3 })
    const result = listActivity(sqlite, { kind: 'File' })
    expect(result.rows).toHaveLength(2)
    expect(Object.fromEntries(result.counts.map((entry) => [entry.kind, entry.count]))).toEqual({
      File: 2,
      Mail: 1,
    })
  })

  // pins: a missing activity table (or any source) contributes no rows instead of failing
  it('tolerates a database without the activity table', () => {
    const sqlite = new Database(':memory:')
    databases.push(sqlite)
    sqlite.exec(
      `CREATE TABLE model_calls (id TEXT PRIMARY KEY, endpoint TEXT, started_at INTEGER, purpose TEXT,
        outcome TEXT, duration_ms INTEGER, request_bytes INTEGER, response_bytes INTEGER,
        request_text TEXT, response_text TEXT, request_truncated INTEGER NOT NULL DEFAULT 0,
        response_truncated INTEGER NOT NULL DEFAULT 0)`,
    )
    sqlite
      .prepare(
        "INSERT INTO model_calls VALUES ('c1', 'https://e.test', 1, 'ask', 'complete', 1, 1, 1, NULL, NULL, 0, 0)",
      )
      .run()
    expect(listActivity(sqlite).rows.map((row) => row.modelCallId)).toEqual(['c1'])
    expect(() =>
      recorderFor(sqlite).record({ kind: 'File', action: 'read', target: 'x.csv', status: 'ok' }),
    ).not.toThrow()
  })

  // pins: a dangling model_call_id (the call was pruned) renders with no purpose, honestly empty
  it('renders a dangling model_call_id with no purpose', () => {
    const sqlite = trailDatabase()
    recorderFor(sqlite).record({
      kind: 'Agent',
      action: 'pass',
      target: 'agent pass',
      status: 'complete',
      modelCallId: 'pruned-call',
      ts: 7,
    })
    const row = listActivity(sqlite).rows[0]
    expect(row?.modelCallId).toBe('pruned-call')
    expect(row?.modelOrPurpose).toBeNull()
    expect(buildActivityCsv(listActivityForExport(sqlite, {}))).toContain('agent pass,complete,')
  })
})

describe('negative controls', () => {
  const SECRET = 'PLANTED-SECRET-VALUE-7f3a'
  const MEMORY = 'PLANTED-MEMORY-CONTENT-91bc'
  const MAIL_BODY = 'PLANTED-MAIL-BODY-SENTINEL-55d0'
  const SUBJECT = 'PLANTED-SUBJECT-SENTINEL-22e8'
  const CELL = 'PLANTED-CELL-VALUE-33aa'

  const seeded = (): Database.Database => {
    const sqlite = trailDatabase()
    sqlite
      .prepare(
        `INSERT INTO model_calls (id, endpoint, started_at, purpose, outcome, request_text, response_text)
         VALUES ('c1', 'https://e.test', 10, 'ask', 'complete', ?, ?)`,
      )
      .run(`prompt ${SECRET} ${CELL}`, `answer ${MEMORY}`)
    sqlite
      .prepare('INSERT INTO memories VALUES (?, ?, ?, ?, NULL, ?, NULL, 1, 1)')
      .run('mem-1', 'fact', MEMORY, `reason ${SECRET}`, 'active')
    sqlite
      .prepare('INSERT INTO inbox_items VALUES (?, ?, ?, ?, 1, 0)')
      .run('mail-1', SUBJECT, MAIL_BODY, 'src')
    const record = recorderFor(sqlite)
    // The real write points, fed exactly what they may record.
    record.record({
      kind: 'Settings',
      action: 'secret-set',
      target: 'llm_key',
      status: 'saved',
      ts: 20,
    })
    record.record({
      kind: 'Memory',
      action: 'remember',
      target: 'mem-1',
      status: 'ok',
      detailCode: 'fact',
      ts: 21,
    })
    record.record({
      kind: 'Mail',
      action: 'poll',
      target: 'mail folder',
      status: 'watching',
      detailCode: 'messages=1,filed=1,unparsed=0',
      routine: true,
      ts: 22,
    })
    record.record({
      kind: 'Mail',
      action: 'handled',
      target: hashedThreadId(SUBJECT),
      status: 'ok',
      ts: 23,
    })
    record.record({
      kind: 'File',
      action: 'read',
      target: 'plan.csv',
      status: 'ok',
      detailCode: 'added=1,removed=0,changed=0',
      ts: 24,
    })
    return sqlite
  }

  // pins: no sensitive planted value reaches the table, a search, or the CSV
  it.each([SECRET, MEMORY, MAIL_BODY, SUBJECT, CELL])(
    'keeps %s out of table, search and CSV',
    (sentinel) => {
      const sqlite = seeded()
      const tableRows = sqlite.prepare('SELECT * FROM activity_events').all() as Record<
        string,
        unknown
      >[]
      expect(JSON.stringify(tableRows)).not.toContain(sentinel)
      for (const row of tableRows) {
        expect(JSON.stringify(row)).not.toContain(sentinel)
      }
      expect(listActivity(sqlite, { search: sentinel, showRoutine: true }).rows).toEqual([])
      const csv = buildActivityCsv(listActivityForExport(sqlite, { showRoutine: true }))
      expect(csv).not.toContain(sentinel)
    },
  )

  // pins: the positive controls do appear, by name and id only
  it('records names and counts for settings, memory, mail and file rows', () => {
    const sqlite = seeded()
    const csv = buildActivityCsv(listActivityForExport(sqlite, { showRoutine: true }))
    expect(csv).toContain('Settings,secret-set,llm_key,saved,')
    expect(csv).toContain('Memory,remember,mem-1,ok,')
    expect(csv).toContain(`Mail,handled,${hashedThreadId(SUBJECT)},ok,`)
    expect(csv).toContain('File,read,plan.csv,ok,')
    expect(listActivity(sqlite, { search: 'llm_key' }).rows.map((row) => row.target)).toEqual([
      'llm_key',
    ])
  })
})

describe('recorder', () => {
  // pins: a path-shaped target is cut to its basename, and fields are bounded
  it('cuts a path target to its basename', () => {
    const sqlite = trailDatabase()
    recorderFor(sqlite).record({
      kind: 'File',
      action: 'read',
      target: 'C:\\Users\\someone\\secret-folder\\plan.csv',
      status: 'ok',
    })
    const row = sqlite.prepare('SELECT target FROM activity_events').get() as { target: string }
    expect(row.target).toBe('plan.csv')
  })

  // pins: retention keeps only the newest rows on insert
  it('prunes to the retention cap keeping the newest rows', () => {
    const sqlite = trailDatabase()
    const insert = sqlite.prepare(
      `INSERT INTO activity_events (id, ts, kind, action, target, status, routine)
       VALUES (?, ?, 'File', 'read', 'f.csv', 'ok', 0)`,
    )
    for (let i = 0; i < 25; i++) insert.run(`evt-${i}`, i)
    pruneActivity(sqlite, 10)
    const rows = sqlite.prepare('SELECT ts FROM activity_events ORDER BY ts').all() as {
      ts: number
    }[]
    expect(rows.map((row) => row.ts)).toEqual([15, 16, 17, 18, 19, 20, 21, 22, 23, 24])
  })

  // pins: the documented cap is 10,000 rows
  it('documents a 10,000 row retention cap', () => {
    expect(ACTIVITY_RETENTION_ROWS).toBe(10_000)
  })

  // pins: a failed insert logs to the console only and never throws into the action path
  it('never throws when the table is missing or unusable', () => {
    const sqlite = new Database(':memory:')
    databases.push(sqlite)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const record = createActivityRecorder({ database: { sqlite } as never })
    expect(() =>
      record.record({ kind: 'File', action: 'read', target: 'x.csv', status: 'ok' }),
    ).not.toThrow()
    expect(error).toHaveBeenCalled()
  })

  // pins: even a recorder whose record() itself throws cannot fail the caller
  it('recordSafely swallows a throwing recorder', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const broken: ActivityRecorder = {
      record: () => {
        throw new Error('boom')
      },
    }
    expect(() =>
      recordSafely(broken, { kind: 'File', action: 'read', target: 'x.csv', status: 'ok' }),
    ).not.toThrow()
    expect(error).toHaveBeenCalled()
  })
})

describe('csvCell formula escaping', () => {
  // pins: every formula prefix char is neutralised with a leading apostrophe
  // (a CR-leading cell is also RFC-quoted, so its escaped form sits inside quotes)
  it.each(['=', '+', '-', '@', '\t'])('escapes a leading %j', (prefix) => {
    expect(csvCell(`${prefix}2+5`)).toBe(`'${prefix}2+5`)
  })

  it('escapes a leading CR and quotes the cell', () => {
    expect(csvCell('\r2+5')).toBe(`"'\r2+5"`)
  })

  // pins: spaces before a formula character do not sneak past
  it('escapes a formula character after leading spaces', () => {
    expect(csvCell('  =2+5')).toBe(`'  =2+5`)
    expect(csvCell('  @SUM(A1)')).toBe(`'  @SUM(A1)`)
  })

  // pins: ordinary values pass through untouched
  it('leaves ordinary values alone', () => {
    expect(csvCell('plan.csv')).toBe('plan.csv')
    expect(csvCell('a=b')).toBe('a=b')
    expect(csvCell('')).toBe('')
  })

  // pins: RFC 4180 quoting doubles quotes and quotes comma/quote/line-break cells
  it('quotes per RFC 4180', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"')
    expect(csvCell('=a,b')).toBe(`"'=a,b"`)
  })
})

describe('buildActivityCsv', () => {
  // pins: fixed columns only, CRLF lines, escaped cells
  it('writes the fixed header and escaped rows', () => {
    const csv = buildActivityCsv([
      {
        id: 'event:1',
        ts: Date.UTC(2026, 0, 2, 3, 4, 5),
        kind: 'Settings',
        action: 'set',
        target: '=cmd',
        status: 'saved',
        detailCode: null,
        routine: false,
        modelCallId: null,
        modelOrPurpose: null,
        durationMs: null,
        requestBytes: null,
        responseBytes: null,
      },
    ])
    const lines = csv.split('\r\n')
    expect(lines[0]).toBe('timestamp,kind,action,target,outcome,model/purpose')
    expect(lines[1]).toBe("2026-01-02T03:04:05.000Z,Settings,set,'=cmd,saved,")
    expect(csv.endsWith('\r\n')).toBe(true)
  })
})
