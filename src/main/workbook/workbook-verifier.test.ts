// @vitest-environment node
import { createHash } from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkbookRow } from '../../shared/workbook'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { listSnapshots } from '../database/workbook-snapshot-repository'
import { guardIpcHandler, handleWorkbookDelta } from '../ipc'
import { parseWorkbookCsv, WorkbookParseError } from './csv-workbook'
import { computeDelta, selectBaseline } from './delta'
import { readWorkbookDelta, WorkbookDeltaError } from './workbook-delta-service'

/* Independent verifier tests (written from the #35 spec, not from the implementation). */

const DAY = 86_400_000
const HEADER = 'id,text,amount_cents,updated_at'
const dirs: string[] = []
const handles: DatabaseHandle[] = []
const tmp = (prefix: string): string => {
  const d = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(d)
  return d
}
const freshDb = (): DatabaseHandle => {
  const h = openDatabase(tmp('verifier-db-'))
  handles.push(h)
  return h
}
afterEach(() => {
  for (const h of handles.splice(0)) h.close()
  for (const d of dirs.splice(0)) {
    try {
      chmodSync(join(d, 'workbook.csv'), 0o600)
    } catch {
      /* not present */
    }
    rmSync(d, { recursive: true, force: true })
  }
})

// ---- seeded PRNG (mulberry32) ----
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const ID_POOL = [
  'a',
  'B',
  'b',
  'é',
  'z',
  '10',
  '9',
  '\uFFFF',
  '\u{1F600}',
  '\u{10000}',
  '中',
  'Ω',
  '',
]
  .filter(Boolean)
  .concat(['a1', 'a10', 'a2', 'A', 'ß', '\uD7FF', '\uE000'])
const AMOUNTS = ['0', '-0', '1', '9007199254740993', '9007199254740992', '-9007199254740993', '100']
const TEXTS = ['', 'x', 'y', 'ü', '😀', 'a,b']
const STAMPS = ['2026-03-01T00:00:00Z', '2026-03-01T00:00:01Z', '2026-03-08T07:00:00Z']

const randomRows = (next: () => number): WorkbookRow[] => {
  const rows: WorkbookRow[] = []
  for (const id of ID_POOL) {
    if (next() < 0.5) continue
    rows.push({
      id,
      text: TEXTS[Math.floor(next() * TEXTS.length)] ?? '',
      amountCents: AMOUNTS[Math.floor(next() * AMOUNTS.length)] ?? '0',
      updatedAt: STAMPS[Math.floor(next() * STAMPS.length)] ?? STAMPS[0] ?? '',
    })
  }
  // shuffle
  for (let i = rows.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    ;[rows[i], rows[j]] = [rows[j] as WorkbookRow, rows[i] as WorkbookRow]
  }
  return rows
}

const cpCompare = (a: string, b: string): number => {
  const x = [...a].map((c) => c.codePointAt(0) as number)
  const y = [...b].map((c) => c.codePointAt(0) as number)
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return (x[i] as number) < (y[i] as number) ? -1 : 1
  }
  return x.length === y.length ? 0 : x.length < y.length ? -1 : 1
}

const oracleDelta = (baseline: WorkbookRow[], current: WorkbookRow[]) => {
  const added: WorkbookRow[] = []
  const removed: WorkbookRow[] = []
  const changed: { before: WorkbookRow; after: WorkbookRow }[] = []
  for (const c of current) {
    const b = baseline.find((x) => x.id === c.id)
    if (!b) added.push(c)
    else if (b.text !== c.text || b.amountCents !== c.amountCents || b.updatedAt !== c.updatedAt)
      changed.push({ before: b, after: c })
  }
  for (const b of baseline) if (!current.some((c) => c.id === b.id)) removed.push(b)
  added.sort((p, q) => cpCompare(p.id, q.id))
  removed.sort((p, q) => cpCompare(p.id, q.id))
  changed.sort((p, q) => cpCompare(p.after.id, q.after.id))
  return { added, removed, changed }
}

describe('verifier: computeDelta vs brute-force oracle (seeded)', () => {
  it('matches the oracle on 2000 random baseline/current pairs', () => {
    const next = rng(35)
    for (let i = 0; i < 2000; i++) {
      const baseline = randomRows(next)
      const current = randomRows(next)
      expect(computeDelta(baseline, current)).toEqual(oracleDelta(baseline, current))
    }
  })

  it('delta(x, x) is empty and delta is antisymmetric in added/removed', () => {
    const next = rng(7)
    for (let i = 0; i < 300; i++) {
      const a = randomRows(next)
      const b = randomRows(next)
      const d = computeDelta(a, b)
      const r = computeDelta(b, a)
      expect(computeDelta(a, a)).toEqual({ added: [], removed: [], changed: [] })
      expect(r.added).toEqual(d.removed)
      expect(r.removed).toEqual(d.added)
      expect(r.changed.map((c) => c.after)).toEqual(d.changed.map((c) => c.before))
    }
  })
})

describe('verifier: selectBaseline vs oracle (seeded)', () => {
  it('matches the oracle for random snapshot sets and nows, including exact edges', () => {
    const next = rng(99)
    for (let i = 0; i < 1500; i++) {
      const n = Math.floor(next() * 6)
      const now = 10 * DAY + Math.floor(next() * 5 * DAY)
      const times = new Set<number>()
      for (let k = 0; k < n; k++) {
        const kind = next()
        times.add(
          kind < 0.2
            ? now - DAY
            : kind < 0.3
              ? now - DAY + 1
              : kind < 0.4
                ? now - DAY - 1
                : Math.floor(next() * 15 * DAY),
        )
      }
      const snaps = [...times].map((capturedAt) => ({ capturedAt, rows: [] as WorkbookRow[] }))
      const frozen = JSON.stringify(snaps)
      const got = selectBaseline(snaps, now)
      expect(JSON.stringify(snaps)).toBe(frozen)
      const eligible = snaps.filter((s) => s.capturedAt <= now - DAY)
      if (snaps.length === 0) {
        expect(got).toEqual({ snapshot: null, windowCovered: false })
      } else if (eligible.length) {
        const best = Math.max(...eligible.map((s) => s.capturedAt))
        expect(got.snapshot?.capturedAt).toBe(best)
        expect(got.windowCovered).toBe(true)
      } else {
        expect(got.snapshot?.capturedAt).toBe(Math.min(...snaps.map((s) => s.capturedAt)))
        expect(got.windowCovered).toBe(false)
      }
    }
  })
})

describe('verifier: CSV edge cases', () => {
  const doc = (line: string) => `${HEADER}\n${line}\n`
  it.each([
    ['offset +00:00', '1,a,1,2026-01-01T00:00:00+00:00'],
    ['offset +02:00', '1,a,1,2026-01-01T00:00:00+02:00'],
    ['date only', '1,a,1,2026-01-01'],
    ['lowercase z', '1,a,1,2026-01-01T00:00:00z'],
    ['no zone', '1,a,1,2026-01-01T00:00:00'],
    ['feb 30', '1,a,1,2026-02-30T00:00:00Z'],
    ['month 13', '1,a,1,2026-13-01T00:00:00Z'],
    ['hour 25', '1,a,1,2026-01-01T25:00:00Z'],
    ['space separator', '1,a,1,2026-01-01 00:00:00Z'],
    ['empty timestamp', '1,a,1,'],
  ])('rejects bad timestamp: %s', (_n, line) => {
    expect(() => parseWorkbookCsv(doc(line))).toThrow(WorkbookParseError)
  })

  it.each([
    ['exponent', '1,a,1e3,2026-01-01T00:00:00Z'],
    ['plus sign', '1,a,+5,2026-01-01T00:00:00Z'],
    ['leading space', '1,a, 5,2026-01-01T00:00:00Z'],
    ['decimal', '1,a,5.00,2026-01-01T00:00:00Z'],
    ['minus only', '1,a,-,2026-01-01T00:00:00Z'],
    ['empty', '1,a,,2026-01-01T00:00:00Z'],
    ['arabic-indic digit', '1,a,٣,2026-01-01T00:00:00Z'],
    ['fullwidth digit', '1,a,５,2026-01-01T00:00:00Z'],
    ['trailing newline in amount', '1,a,"5\n",2026-01-01T00:00:00Z'],
    ['thousands sep', '1,a,"1,000",2026-01-01T00:00:00Z'],
  ])('rejects bad amount: %s', (_n, line) => {
    expect(() => parseWorkbookCsv(doc(line))).toThrow(WorkbookParseError)
  })

  it.each([
    ['empty file', ''],
    ['only newline', '\n'],
    ['wrong case header', 'ID,text,amount_cents,updated_at\n'],
    ['reordered header', 'text,id,amount_cents,updated_at\n'],
    ['extra header column', `${HEADER},extra\n`],
    ['missing header column', 'id,text,amount_cents\n'],
    ['header with spaces', 'id, text,amount_cents,updated_at\n'],
    ['row with 3 fields', `${HEADER}\n1,a,1\n`],
    ['row with 5 fields', `${HEADER}\n1,a,1,2026-01-01T00:00:00Z,x\n`],
    ['stray quote in unquoted field', `${HEADER}\n1,a"b,1,2026-01-01T00:00:00Z\n`],
    ['unterminated quote', `${HEADER}\n1,"abc,1,2026-01-01T00:00:00Z\n`],
    [
      'duplicate id (quoted vs unquoted)',
      `${HEADER}\n1,a,1,2026-01-01T00:00:00Z\n"1",b,2,2026-01-01T00:00:00Z\n`,
    ],
    ['empty quoted id', `${HEADER}\n"",a,1,2026-01-01T00:00:00Z\n`],
  ])('rejects: %s', (_n, text) => {
    expect(() => parseWorkbookCsv(text)).toThrow(WorkbookParseError)
  })

  it('does not trim ids, so " 1" and "1" are distinct rows', () => {
    const rows = parseWorkbookCsv(
      `${HEADER}\n 1,a,1,2026-01-01T00:00:00Z\n1,b,1,2026-01-01T00:00:00Z\n`,
    )
    expect(rows.map((r) => r.id)).toEqual([' 1', '1'])
  })

  it('never produces an object with extra keys or non-string amounts (injection-ish ids)', () => {
    const rows = parseWorkbookCsv(
      `${HEADER}\n__proto__,"=cmd|' /C calc'!A0",1,2026-01-01T00:00:00Z\nconstructor,x,2,2026-01-01T00:00:00Z\n`,
    )
    expect(rows.map((r) => Object.keys(r))).toEqual([
      ['id', 'text', 'amountCents', 'updatedAt'],
      ['id', 'text', 'amountCents', 'updatedAt'],
    ])
    // ids named like Object.prototype members must still diff correctly
    expect(computeDelta([], rows).added).toHaveLength(2)
    expect(computeDelta(rows, rows)).toEqual({ added: [], removed: [], changed: [] })
  })

  it('handles a lone-CR (old Mac) file deterministically: parses or throws typed, never a raw error', () => {
    try {
      const rows = parseWorkbookCsv(`${HEADER}\r1,a,1,2026-01-01T00:00:00Z\r`)
      expect(rows).toHaveLength(1)
    } catch (e) {
      expect(e).toBeInstanceOf(WorkbookParseError)
    }
  })

  it('parses a 20k-row workbook promptly and exactly', () => {
    const lines = [HEADER]
    for (let i = 0; i < 20_000; i++)
      lines.push(`id-${i},"t, ${i}",${9007199254740993n + BigInt(i)},2026-01-01T00:00:00Z`)
    const t = Date.now()
    const rows = parseWorkbookCsv(lines.join('\n'))
    expect(Date.now() - t).toBeLessThan(5000)
    expect(rows).toHaveLength(20_000)
    expect(rows[19_999]?.amountCents).toBe('9007199254760992')
  })
})

describe('verifier: upgrade of an existing database created by migrations 0000-0002', () => {
  it('applies 0003 and 0004 on top of existing data, keeps it, and is idempotent', () => {
    const dir = tmp('verifier-upgrade-')
    const migrations = join(__dirname, '..', 'database', 'migrations')
    const journal = JSON.parse(readFileSync(join(migrations, 'meta', '_journal.json'), 'utf8')) as {
      entries: { idx: number; when: number; tag: string }[]
    }
    // #39 added 0005 (model_calls); #41 added 0007 (action_receipts); #43 added 0006
    // (memories), appended with a "when" after 0007 so it still applies to an
    // existing 0007 database (D86); #50 added 0008 (calendar) and #51 added 0009 (mail).
    expect(journal.entries.map((e) => e.idx)).toEqual([0, 1, 2, 3, 4, 5, 7, 6, 8, 9, 10])
    // strictly increasing "when" (the runner skips by timestamp)
    for (let i = 1; i < journal.entries.length; i++) {
      expect(journal.entries[i]?.when).toBeGreaterThan(journal.entries[i - 1]?.when ?? 0)
    }
    const old = new Database(join(dir, 'nexuus.db'))
    old.exec(
      'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at INTEGER NOT NULL)',
    )
    for (const entry of journal.entries.slice(0, 3)) {
      const sql = readFileSync(join(migrations, `${entry.tag}.sql`), 'utf8')
      for (const stmt of sql.split('--> statement-breakpoint'))
        if (stmt.trim()) old.exec(stmt.trim())
      old
        .prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
        .run(createHash('sha256').update(sql).digest('hex'), entry.when)
    }
    old
      .prepare("INSERT INTO meta (key, value, updated_at) VALUES ('data_source_path','/x',1)")
      .run()
    expect(
      old.prepare("SELECT name FROM sqlite_master WHERE name='workbook_snapshots'").get(),
    ).toBeUndefined()
    old.close()

    const upgraded = openDatabase(dir)
    handles.push(upgraded)
    expect(
      upgraded.sqlite.prepare("SELECT value FROM meta WHERE key='data_source_path'").get(),
    ).toEqual({ value: '/x' })
    // #39 added 0005, #41 added 0007, #43 added 0006, #50 added 0008, #51
    // added 0009 and #47 added 0010, so eleven migrations are recorded.
    expect(upgraded.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual(
      {
        n: 11,
      },
    )
    const cols = upgraded.sqlite.prepare("PRAGMA table_info('workbook_snapshots')").all() as {
      name: string
      type: string
      notnull: number
      pk: number
    }[]
    expect(cols.map((c) => [c.name, c.type.toLowerCase(), c.notnull, c.pk])).toEqual([
      ['source_path', 'text', 1, 1],
      ['captured_at', 'integer', 1, 2],
      ['rows', 'text', 1, 0],
    ])
    // usable after upgrade
    const src = tmp('verifier-src-')
    writeFileSync(join(src, 'workbook.csv'), `${HEADER}\n1,a,1,2026-01-01T00:00:00Z\n`)
    expect(readWorkbookDelta({ db: upgraded, dataSourcePath: src, now: 5 * DAY }).status).toBe(
      'no-baseline',
    )
    upgraded.close()
    handles.pop()
    // reopen: no re-apply, data intact
    const again = openDatabase(dir)
    handles.push(again)
    // The same eleven rows after reopening: no migration re-applied (idempotent).
    expect(again.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()).toEqual({
      n: 11,
    })
    expect(listSnapshots(again, resolve(src))).toHaveLength(1)
  })
})

describe('verifier: service retention invariant under repeated reads with changing data', () => {
  it('keeps exactly the snapshots at/after the baseline, never grows past the changes inside the window + 1', () => {
    const db = freshDb()
    const src = tmp('verifier-src-')
    const next = rng(2026)
    const model: { capturedAt: number; text: string }[] = []
    let now = Date.UTC(2026, 0, 1)
    let version = 0
    let lastText = ''
    for (let i = 0; i < 300; i++) {
      now += Math.floor(next() * 3 * 3_600_000) + 1
      if (next() < 0.5) version++
      const text = `v${version}`
      writeFileSync(join(src, 'workbook.csv'), `${HEADER}\n1,${text},1,2026-01-01T00:00:00Z\n`)
      const result = readWorkbookDelta({ db, dataSourcePath: src, now })
      if (model.length === 0 || text !== lastText) model.push({ capturedAt: now, text })
      lastText = text
      // oracle prune
      const eligible = model.filter((m) => m.capturedAt <= now - DAY)
      const keepFrom = eligible.length
        ? Math.max(...eligible.map((m) => m.capturedAt))
        : Math.min(...model.map((m) => m.capturedAt))
      for (let k = model.length - 1; k >= 0; k--) {
        if ((model[k] as { capturedAt: number }).capturedAt < keepFrom) model.splice(k, 1)
      }
      expect(listSnapshots(db, resolve(src)).map((s) => s.capturedAt)).toEqual(
        model.map((m) => m.capturedAt),
      )
      // delta semantic oracle: baseline text vs current
      if (i > 0) {
        const baseText = model.find((m) => m.capturedAt === keepFrom)?.text
        expect(result.status).toBe('ok')
        expect(result.baselineCapturedAt).toBe(keepFrom)
        expect(result.delta.changed.length).toBe(baseText === text ? 0 : 1)
        expect(result.delta.added).toEqual([])
        expect(result.delta.removed).toEqual([])
      }
    }
  })
})

describe('verifier: path handling and error leakage', () => {
  const trusted = pathToFileURL('/app/out/renderer/index.html').toString()
  const targets = { appFileUrl: trusted, devServerUrl: 'http://localhost:5173' }
  // the registered handler wraps handleWorkbookDelta in guardIpcHandler
  const run = (db: DatabaseHandle, dataSourcePath: string | null) =>
    guardIpcHandler(() =>
      handleWorkbookDelta({
        senderUrl: trusted,
        payload: {},
        navigationTargets: targets,
        readWorkbookDelta: () => readWorkbookDelta({ db, dataSourcePath, now: 5 * DAY }),
      }),
    )

  it('a path with ".." segments or a trailing slash still resolves only <dir>/workbook.csv', () => {
    const db = freshDb()
    const base = tmp('verifier-trav-')
    mkdirSync(join(base, 'inner'))
    writeFileSync(join(base, 'workbook.csv'), `${HEADER}\n1,a,1,2026-01-01T00:00:00Z\n`)
    const r = readWorkbookDelta({ db, dataSourcePath: `${join(base, 'inner')}/../`, now: 5 * DAY })
    expect(r.status).toBe('no-baseline')
  })

  it('a null-byte path surfaces as a generic envelope, not a raw error with the path', () => {
    const db = freshDb()
    const res = run(db, `/tmp/evil\0dir`)
    expect(res.ok).toBe(false)
    expect(JSON.stringify(res)).not.toContain('evil')
  })

  it('an unreadable (chmod 000) workbook gives a generic envelope without the absolute path', () => {
    if (process.getuid?.() === 0) return
    const db = freshDb()
    const src = tmp('verifier-perm-')
    const file = join(src, 'workbook.csv')
    writeFileSync(file, `${HEADER}\n1,a,1,2026-01-01T00:00:00Z\n`)
    chmodSync(file, 0)
    const res = run(db, src)
    expect(res.ok).toBe(false)
    expect(JSON.stringify(res)).not.toContain(src)
    expect(listSnapshots(db, resolve(src))).toEqual([])
  })

  it('a symlinked workbook.csv is followed only to a regular CSV; a symlink to a non-CSV yields invalid, not content leakage', () => {
    const db = freshDb()
    const src = tmp('verifier-sym-')
    const secret = join(tmp('verifier-secret-'), 'passwd.txt')
    writeFileSync(secret, 'root:x:0:0:SECRETCONTENT\n')
    symlinkSync(secret, join(src, 'workbook.csv'))
    const res = run(db, src)
    expect(res.ok).toBe(false)
    expect(JSON.stringify(res)).not.toContain('SECRETCONTENT')
    expect(JSON.stringify(res)).not.toContain(src)
  })

  it('a dangling symlink is file_missing', () => {
    const db = freshDb()
    const src = tmp('verifier-dangle-')
    symlinkSync(join(src, 'nope'), join(src, 'workbook.csv'))
    try {
      readWorkbookDelta({ db, dataSourcePath: src, now: 1 })
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(WorkbookDeltaError)
      expect((e as WorkbookDeltaError).code).toBe('file_missing')
      expect((e as Error).message).not.toContain(src)
    }
  })

  it('error messages of typed errors never contain the data-source path', () => {
    const db = freshDb()
    const src = tmp('verifier-msg-')
    writeFileSync(join(src, 'workbook.csv'), 'garbage')
    for (const p of [src, join(src, 'missing'), null]) {
      try {
        readWorkbookDelta({ db, dataSourcePath: p, now: 1 })
      } catch (e) {
        expect((e as Error).message).not.toContain(src)
      }
    }
  })

  it('reads a ~5MB workbook (60k rows) correctly in reasonable time (sync main-thread cost recorded)', () => {
    const db = freshDb()
    const src = tmp('verifier-big-')
    const lines = [HEADER]
    for (let i = 0; i < 60_000; i++)
      lines.push(`row-${i},"some longer text, with comma ${i}",${i * 100},2026-01-01T00:00:00Z`)
    writeFileSync(join(src, 'workbook.csv'), lines.join('\n'))
    const t = Date.now()
    const first = readWorkbookDelta({ db, dataSourcePath: src, now: 5 * DAY })
    const ms = Date.now() - t
    expect(first.status).toBe('no-baseline')
    expect(ms).toBeLessThan(10_000)
    const second = readWorkbookDelta({ db, dataSourcePath: src, now: 5 * DAY + 1000 })
    expect(second.delta).toEqual({ added: [], removed: [], changed: [] })
  })
})

describe('verifier: IPC payload and sender strictness', () => {
  const trusted = pathToFileURL('/app/out/renderer/index.html').toString()
  const targets = { appFileUrl: trusted, devServerUrl: 'http://localhost:5173' }
  let called = 0
  const dep = () => {
    called++
    return {
      status: 'no-baseline' as const,
      baselineCapturedAt: null,
      windowCovered: false,
      delta: { added: [], removed: [], changed: [] },
    }
  }
  it.each([
    [{ now: 1 }],
    [{ path: '/etc' }],
    [[]],
    [null],
    [undefined],
    ['{}'],
    [{ __proto__: { now: 1 }, extra: 1 }],
  ])('rejects payload %j without reading', (payload) => {
    called = 0
    const res = handleWorkbookDelta({
      senderUrl: trusted,
      payload,
      navigationTargets: targets,
      readWorkbookDelta: dep,
    })
    expect(res.ok).toBe(false)
    expect(called).toBe(0)
  })
  it.each([
    [null],
    [''],
    ['https://evil.example/'],
    ['file:///tmp/other.html'],
    ['http://localhost:5173.evil.example/'],
    ['http://localhost:5174/'],
  ])('rejects sender %j without reading', (senderUrl) => {
    called = 0
    const res = handleWorkbookDelta({
      senderUrl,
      payload: {},
      navigationTargets: targets,
      readWorkbookDelta: dep,
    })
    expect(res).toMatchObject({ ok: false, error: { code: 'UNTRUSTED_SENDER' } })
    expect(called).toBe(0)
  })
})
