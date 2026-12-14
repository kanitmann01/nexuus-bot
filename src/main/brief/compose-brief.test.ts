// @vitest-environment node

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { type Brief, briefSchema } from '../../shared/brief'
import type { InboxItem } from '../../shared/ipc-contract'
import type { LegacyWorkbookDeltaResult, WorkbookRow } from '../../shared/workbook'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { readWorkbookDelta, WorkbookDeltaError } from '../workbook/workbook-delta-service'
import {
  type ComposeBriefInput,
  captureInbox,
  captureWorkbook,
  composeBrief,
} from './compose-brief'

const NOW = 1_772_611_200_000
const HOUR_MS = 3_600_000
const BASELINE_AT = 1_772_524_800_000
const DATA_SOURCE = join('data', 'source')
const EXPECTED_PATH = join(DATA_SOURCE, 'workbook.csv')

const row = (id: string, amountCents: string, text = `row ${id}`): WorkbookRow => ({
  id,
  text,
  amountCents,
  updatedAt: '2026-03-03T07:00:00Z',
})

/** A changed row: same id and text, so the highlight text is unambiguous. */
const change = (id: string, before: string, after: string) => ({
  before: row(id, before),
  after: row(id, after),
})

const deltaResult = (
  delta: Partial<LegacyWorkbookDeltaResult['delta']>,
  overrides: Partial<LegacyWorkbookDeltaResult> = {},
): LegacyWorkbookDeltaResult => ({
  status: 'ok',
  baselineCapturedAt: BASELINE_AT,
  windowCovered: true,
  delta: { added: [], removed: [], changed: [], ...delta },
  ...overrides,
})

const compose = (
  workbook: ComposeBriefInput['workbook'],
  inbox: readonly InboxItem[] = [],
  now = NOW,
): Brief => composeBrief({ workbook, inbox, dataSourcePath: DATA_SOURCE, now })

const composeOk = (
  delta: Partial<LegacyWorkbookDeltaResult['delta']>,
  overrides: Partial<LegacyWorkbookDeltaResult> = {},
): Brief => compose({ ok: true, result: deltaResult(delta, overrides) })

const okWorkbook = (brief: Brief) => {
  if (brief.workbook.status !== 'ok') {
    throw new Error(`expected an ok workbook, got ${brief.workbook.status}`)
  }
  return brief.workbook
}

const highlightKey = (brief: Brief): string[] =>
  okWorkbook(brief).highlights.map((entry) => `${entry.kind}:${entry.id}`)

const item = (id: string, receivedAt: number, read = false, title = `title ${id}`): InboxItem => ({
  id,
  title,
  body: `body of ${id}`,
  source: `source ${id}`,
  receivedAt,
  read,
})

describe('composeBrief: workbook states', () => {
  it.each(['no_data_source', 'file_missing'] as const)(
    'maps the %s error to a missing section with the expected path',
    (code) => {
      const brief = compose({ ok: false, code })

      expect(brief.workbook).toEqual({
        status: 'missing',
        reason: code,
        expectedPath: EXPECTED_PATH,
      })
    },
  )

  it('maps invalid_csv to an invalid section with the expected path', () => {
    expect(compose({ ok: false, code: 'invalid_csv' }).workbook).toEqual({
      status: 'invalid',
      expectedPath: EXPECTED_PATH,
    })
  })

  it('keeps a recorded baseline on a missing section, so health can tell a break from a first look', () => {
    const brief = composeBrief({
      workbook: { ok: false, code: 'file_missing' },
      inbox: [],
      dataSourcePath: DATA_SOURCE,
      hadBaseline: true,
      now: NOW,
    })

    expect(brief.workbook).toEqual({
      status: 'missing',
      reason: 'file_missing',
      expectedPath: EXPECTED_PATH,
      hadBaseline: true,
    })
  })

  it('maps a no-baseline delta to the no-baseline section', () => {
    const brief = compose({
      ok: true,
      result: deltaResult(
        {},
        { status: 'no-baseline', baselineCapturedAt: null, windowCovered: false },
      ),
    })

    expect(brief.workbook).toEqual({ status: 'no-baseline' })
  })

  it('passes baselineCapturedAt and counts through for an ok delta', () => {
    const brief = composeOk({
      added: [row('a1', '10'), row('a2', '20')],
      removed: [row('r1', '30')],
      changed: [change('c1', '1', '2'), change('c2', '3', '4'), change('c3', '5', '6')],
    })

    const workbook = okWorkbook(brief)
    expect(workbook.baselineCapturedAt).toBe(BASELINE_AT)
    expect(workbook.counts).toEqual({ added: 2, changed: 3, removed: 1 })
  })

  it('reports windowCovered true when the delta says so', () => {
    expect(okWorkbook(composeOk({}, { windowCovered: true })).windowCovered).toBe(true)
  })

  it('reports windowCovered false when the delta says so', () => {
    expect(okWorkbook(composeOk({}, { windowCovered: false })).windowCovered).toBe(false)
  })

  it('gives an empty ok delta zero counts and no highlights', () => {
    const workbook = okWorkbook(composeOk({}))

    expect(workbook.counts).toEqual({ added: 0, changed: 0, removed: 0 })
    expect(workbook.highlights).toEqual([])
  })

  it('stamps generatedAt with the injected now and never reads a clock itself', () => {
    expect(compose({ ok: false, code: 'file_missing' }, [], 1234).generatedAt).toBe(1234)
    expect(composeOk({}).generatedAt).toBe(NOW)
    expect(compose({ ok: false, code: 'invalid_csv' }, [], 0).generatedAt).toBe(0)
  })

  it('produces a value that satisfies briefSchema in every state', () => {
    const inbox = [item('a', 1_000), item('b', 2_000, true)]
    const outputs = [
      compose({ ok: false, code: 'no_data_source' }, inbox),
      compose({ ok: false, code: 'file_missing' }, inbox),
      compose({ ok: false, code: 'invalid_csv' }, inbox),
      compose(
        {
          ok: true,
          result: deltaResult(
            {},
            { status: 'no-baseline', baselineCapturedAt: null, windowCovered: false },
          ),
        },
        inbox,
      ),
      composeOk({ added: [row('a1', '-5')], changed: [change('c1', '0', '9')] }),
      composeOk({}, { windowCovered: false }),
    ]

    for (const brief of outputs) {
      expect(briefSchema.safeParse(brief).success).toBe(true)
    }
  })
})

describe('composeBrief: highlights', () => {
  it('builds a changed highlight with the current amount and the signed delta', () => {
    const brief = composeOk({ changed: [change('c1', '100', '350')] })

    expect(okWorkbook(brief).highlights).toEqual([
      { kind: 'changed', id: 'c1', text: 'row c1', amountCents: '350', deltaCents: '250' },
    ])
  })

  it('signs a falling amount with a minus and keeps a zero delta as "0"', () => {
    const brief = composeOk({
      changed: [change('down', '1000', '400'), change('same', '77', '77')],
    })

    const byId = new Map(okWorkbook(brief).highlights.map((entry) => [entry.id, entry]))
    expect(byId.get('down')).toMatchObject({ amountCents: '400', deltaCents: '-600' })
    expect(byId.get('same')).toMatchObject({ amountCents: '77', deltaCents: '0' })
  })

  it('builds added and removed highlights with a null delta', () => {
    const brief = composeOk({ added: [row('a1', '1250')], removed: [row('r1', '-4550')] })

    expect(okWorkbook(brief).highlights).toEqual([
      { kind: 'added', id: 'a1', text: 'row a1', amountCents: '1250', deltaCents: null },
      { kind: 'removed', id: 'r1', text: 'row r1', amountCents: '-4550', deltaCents: null },
    ])
  })

  it('computes deltas beyond Number.MAX_SAFE_INTEGER exactly', () => {
    const brief = composeOk({
      changed: [
        change('up', '0', '12345678901234567891'),
        change('down', '100', '-12345678901234567890'),
        change('near', '9007199254740993', '9007199254740995'),
      ],
    })

    const byId = new Map(okWorkbook(brief).highlights.map((entry) => [entry.id, entry]))
    expect(byId.get('up')).toMatchObject({
      amountCents: '12345678901234567891',
      deltaCents: '12345678901234567891',
    })
    expect(byId.get('down')).toMatchObject({
      amountCents: '-12345678901234567890',
      deltaCents: '-12345678901234567990',
    })
    expect(byId.get('near')).toMatchObject({ deltaCents: '2' })
  })

  it('ranks changed rows by absolute delta, descending, with BigInt precision', () => {
    // As Numbers 9007199254740992 and 9007199254740993 are equal, so a Number
    // ranking would fall back to the id order ("a" before "b"); BigInt keeps "b" first.
    const brief = composeOk({
      changed: [
        change('a', '0', '9007199254740992'),
        change('b', '0', '9007199254740993'),
        change('c', '0', '1'),
        change('d', '0', '-9007199254740994'),
      ],
    })

    expect(highlightKey(brief)).toEqual(['changed:d', 'changed:b', 'changed:a'])
  })

  it('ranks by absolute value, so a large negative delta beats a smaller positive one', () => {
    const brief = composeOk({
      changed: [
        change('plus', '0', '12345678901234567891'),
        change('minus', '0', '-12345678901234567890'),
        change('small', '0', '5'),
      ],
    })

    // |+...891| > |-...890| although both round to the same Number.
    expect(highlightKey(brief)).toEqual(['changed:plus', 'changed:minus', 'changed:small'])
  })

  it('ranks added rows by absolute amount, descending, with BigInt precision', () => {
    const brief = composeOk({
      added: [
        row('a', '-9007199254740992'),
        row('b', '9007199254740993'),
        row('c', '10'),
        row('d', '-20'),
      ],
    })

    expect(highlightKey(brief)).toEqual(['added:b', 'added:a', 'added:d'])
  })

  it('ranks removed rows by absolute amount, descending, with BigInt precision', () => {
    const brief = composeOk({
      removed: [
        row('a', '9007199254740992'),
        row('b', '-9007199254740993'),
        row('c', '1'),
        row('d', '-12345678901234567890'),
      ],
    })

    expect(highlightKey(brief)).toEqual(['removed:d', 'removed:b', 'removed:a'])
  })

  it('breaks ties by id ascending regardless of the input order', () => {
    const forward = composeOk({
      changed: [change('a', '0', '50'), change('b', '0', '-50'), change('c', '0', '50')],
    })
    const reversed = composeOk({
      changed: [change('c', '0', '50'), change('b', '0', '-50'), change('a', '0', '50')],
    })

    expect(highlightKey(forward)).toEqual(['changed:a', 'changed:b', 'changed:c'])
    expect(highlightKey(reversed)).toEqual(['changed:a', 'changed:b', 'changed:c'])
  })

  it('breaks added and removed ties by id ascending too', () => {
    const brief = composeOk({
      added: [row('z', '5'), row('m', '-5'), row('a', '5')],
      removed: [row('y', '9'), row('b', '9')],
    })

    // Top 3 overall: all three added rows fill the cap.
    expect(highlightKey(brief)).toEqual(['added:a', 'added:m', 'added:z'])
    expect(highlightKey(composeOk({ removed: [row('y', '9'), row('b', '9')] }))).toEqual([
      'removed:b',
      'removed:y',
    ])
  })

  it('lists changed first, then added, then removed, whatever the magnitudes', () => {
    const brief = composeOk({
      changed: [change('c1', '0', '1')],
      added: [row('a1', '999999999999999999')],
      removed: [row('r1', '-999999999999999999999')],
    })

    expect(highlightKey(brief)).toEqual(['changed:c1', 'added:a1', 'removed:r1'])
  })

  it('keeps only the top three overall across changed, added and removed', () => {
    const brief = composeOk({
      changed: [change('c1', '0', '3'), change('c2', '0', '9')],
      added: [row('a1', '10'), row('a2', '500')],
      removed: [row('r1', '5000')],
    })

    expect(highlightKey(brief)).toEqual(['changed:c2', 'changed:c1', 'added:a2'])
    // The counts still describe everything that changed, not just the highlights.
    expect(okWorkbook(brief).counts).toEqual({ added: 2, changed: 2, removed: 1 })
  })

  it('caps at three when there are many changed rows and reports the full count', () => {
    const brief = composeOk({
      changed: Array.from({ length: 8 }, (_, index) => change(`c${index}`, '0', `${index + 1}`)),
      added: [row('a1', '1')],
    })

    expect(highlightKey(brief)).toEqual(['changed:c7', 'changed:c6', 'changed:c5'])
    expect(okWorkbook(brief).counts).toEqual({ added: 1, changed: 8, removed: 0 })
  })

  it('fills the cap from added and removed when nothing changed', () => {
    const brief = composeOk({
      added: [row('a1', '1'), row('a2', '2')],
      removed: [row('r1', '3'), row('r2', '4')],
    })

    expect(highlightKey(brief)).toEqual(['added:a2', 'added:a1', 'removed:r2'])
  })

  it('does not mutate the delta it was given', () => {
    const result = deltaResult({
      changed: [change('c1', '0', '1'), change('c2', '0', '9')],
      added: [row('a2', '1'), row('a1', '1')],
    })
    const snapshot = structuredClone(result)

    compose({ ok: true, result })

    expect(result).toEqual(snapshot)
  })
})

describe('composeBrief: inbox', () => {
  it('counts every unread item but lists only the three newest unread', () => {
    const brief = compose({ ok: false, code: 'file_missing' }, [
      item('u1', 1_000),
      item('u2', 5_000),
      item('u3', 3_000),
      item('u4', 4_000),
      item('u5', 2_000),
      item('read-newest', 9_000, true),
    ])

    expect(brief.inbox.unreadCount).toBe(5)
    expect(brief.inbox.items.map((entry) => entry.id)).toEqual(['u2', 'u4', 'u3'])
  })

  it('exposes exactly id, title, source and receivedAt for each item', () => {
    const brief = compose({ ok: false, code: 'file_missing' }, [item('u1', 1_000)])

    expect(brief.inbox.items).toEqual([
      { id: 'u1', title: 'title u1', source: 'source u1', receivedAt: 1_000 },
    ])
  })

  it('excludes read items from the list and from the count', () => {
    const brief = compose({ ok: false, code: 'file_missing' }, [
      item('r1', 3_000, true),
      item('u1', 1_000),
      item('r2', 2_000, true),
    ])

    expect(brief.inbox.unreadCount).toBe(1)
    expect(brief.inbox.items.map((entry) => entry.id)).toEqual(['u1'])
  })

  it('breaks receivedAt ties by id ascending', () => {
    const brief = compose({ ok: false, code: 'file_missing' }, [
      item('c', 1_000),
      item('a', 1_000),
      item('d', 1_000),
      item('b', 1_000),
    ])

    expect(brief.inbox.items.map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
    expect(brief.inbox.unreadCount).toBe(4)
  })

  it('handles an empty inbox and an all-read inbox', () => {
    expect(compose({ ok: false, code: 'file_missing' }, []).inbox).toEqual({
      unreadCount: 0,
      items: [],
    })
    expect(
      compose({ ok: false, code: 'file_missing' }, [item('r1', 1, true), item('r2', 2, true)])
        .inbox,
    ).toEqual({ unreadCount: 0, items: [] })
  })

  it('does not reorder or mutate the inbox it was given', () => {
    const input = Object.freeze([
      Object.freeze(item('u1', 1_000)),
      Object.freeze(item('u2', 3_000)),
      Object.freeze(item('u3', 2_000)),
    ])

    const brief = compose({ ok: false, code: 'file_missing' }, input)

    expect(brief.inbox.items.map((entry) => entry.id)).toEqual(['u2', 'u3', 'u1'])
    expect(input.map((entry) => entry.id)).toEqual(['u1', 'u2', 'u3'])
  })

  it.each([['no_data_source'], ['file_missing'], ['invalid_csv']] as const)(
    'still yields the inbox section when the workbook failed with %s',
    (code) => {
      const brief = compose({ ok: false, code }, [item('u1', 1_000), item('u2', 2_000)])

      expect(brief.workbook.status === 'missing' || brief.workbook.status === 'invalid').toBe(true)
      expect(brief.inbox.unreadCount).toBe(2)
      expect(brief.inbox.items.map((entry) => entry.id)).toEqual(['u2', 'u1'])
    },
  )

  it('yields the same inbox section for every workbook state', () => {
    const inbox = [item('u1', 1_000), item('u2', 2_000, true), item('u3', 3_000)]
    const expected = {
      unreadCount: 2,
      items: [expect.objectContaining({ id: 'u3' }), expect.objectContaining({ id: 'u1' })],
    }

    expect(compose({ ok: false, code: 'invalid_csv' }, inbox).inbox).toEqual(expected)
    expect(
      compose({ ok: true, result: deltaResult({ added: [row('a', '1')] }) }, inbox).inbox,
    ).toEqual(expected)
  })
})

describe('captureWorkbook', () => {
  it.each([['no_data_source'], ['file_missing'], ['invalid_csv']] as const)(
    'maps a WorkbookDeltaError(%s) to { ok: false, code }',
    async (code) => {
      const outcome = await captureWorkbook(() => {
        throw new WorkbookDeltaError(code, 'whatever')
      })

      expect(outcome).toEqual({ ok: false, code })
    },
  )

  it('passes a delta result through as { ok: true, result }', async () => {
    const result = deltaResult({ added: [row('a', '1')] })

    expect(await captureWorkbook(() => result)).toEqual({ ok: true, result })
  })

  it('does not call the read until it is invoked, and calls it exactly once', async () => {
    let calls = 0
    await captureWorkbook(() => {
      calls += 1
      return deltaResult({})
    })

    expect(calls).toBe(1)
  })

  it.each([['ENOENT'], ['EACCES'], ['EPERM']])(
    'attributes a filesystem error (%s) to the workbook as unreadable',
    async (code) => {
      const fsError = Object.assign(new Error(code), { code })
      expect(
        await captureWorkbook(() => {
          throw fsError
        }),
      ).toEqual({ ok: false, code: 'unreadable' })
    },
  )

  it.each([
    ['an Error', new Error('disk I/O error')],
    ['a TypeError', new TypeError('x is not a function')],
    ['a SQLite error', new Database.SqliteError('database is locked', 'SQLITE_BUSY')],
    [
      'an Error that only looks like a delta error',
      Object.assign(new Error('look-alike'), { code: 'file_missing' }),
    ],
    ['a thrown string', 'boom'],
  ])('rethrows %s unchanged', async (_name, thrown) => {
    await expect(
      captureWorkbook(() => {
        throw thrown
      }),
    ).rejects.toBe(thrown)
  })
})

describe('captureInbox', () => {
  it('passes a successful read through', () => {
    const items: InboxItem[] = []
    expect(captureInbox(() => items)).toBe(items)
  })

  it('names a SQLite store failure', () => {
    expect(() =>
      captureInbox(() => {
        throw new Database.SqliteError('database is locked', 'SQLITE_BUSY')
      }),
    ).toThrow('The inbox store could not be read.')
  })

  it('names a SQLite failure wrapped by the query layer', () => {
    const cause = new Database.SqliteError('unable to open database file', 'SQLITE_CANTOPEN')
    expect(() =>
      captureInbox(() => {
        throw new Error('query failed', { cause })
      }),
    ).toThrow('The inbox store could not be read.')
  })

  it('rethrows a programmer error unchanged', () => {
    const bug = new TypeError('rows.map is not a function')
    expect(() =>
      captureInbox(() => {
        throw bug
      }),
    ).toThrow(bug)
  })
})

const readFixture = (folder: string): string => readFileSync(join(folder, 'workbook.csv'), 'utf8')

describe('composeBrief with the real workbook service', () => {
  const T0 = Date.UTC(2026, 2, 3, 8, 0, 0)
  const fixtures = join(__dirname, '..', 'workbook', '__fixtures__')
  const baselineFolder = join(fixtures, 'sample-baseline')
  const sampleFolder = join(fixtures, 'sample')

  const directories: string[] = []
  const handles: DatabaseHandle[] = []

  const freshDatabase = (): DatabaseHandle => {
    const directory = mkdtempSync(join(tmpdir(), 'nexuus-brief-'))
    directories.push(directory)
    const handle = openDatabase(directory)
    handles.push(handle)
    return handle
  }

  afterEach(() => {
    for (const handle of handles.splice(0)) handle.close()
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  const briefAt = async (db: DatabaseHandle, dataSourcePath: string, now: number): Promise<Brief> =>
    composeBrief({
      workbook: await captureWorkbook(() => readWorkbookDelta({ db, dataSourcePath, now })),
      inbox: [],
      dataSourcePath,
      now,
    })

  it('names workbook.xlsx as the expected path when that is the only workbook', async () => {
    const db = freshDatabase()
    const folder = mkdtempSync(join(tmpdir(), 'nexuus-brief-xlsx-'))
    directories.push(folder)
    writeFileSync(join(folder, 'workbook.xlsx'), Buffer.from('not a workbook'))

    expect((await briefAt(db, folder, T0)).workbook).toEqual({
      status: 'invalid',
      expectedPath: join(folder, 'workbook.xlsx'),
    })
  })

  it('walks missing, no-baseline, then a covered delta 25 hours later', async () => {
    const db = freshDatabase()
    const folder = mkdtempSync(join(tmpdir(), 'nexuus-brief-folder-'))
    directories.push(folder)

    // No workbook.csv yet.
    expect((await briefAt(db, folder, T0)).workbook).toEqual({
      status: 'missing',
      reason: 'file_missing',
      expectedPath: join(folder, 'workbook.csv'),
    })

    // First read ever: the snapshot is recorded, nothing to compare.
    writeFileSync(join(folder, 'workbook.csv'), readFixture(baselineFolder))
    expect((await briefAt(db, folder, T0)).workbook).toEqual({ status: 'no-baseline' })

    // 25 hours later with the "after" state: the 24h window is covered.
    writeFileSync(join(folder, 'workbook.csv'), readFixture(sampleFolder))
    const covered = await briefAt(db, folder, T0 + 25 * HOUR_MS)
    const workbook = okWorkbook(covered)
    expect(workbook.windowCovered).toBe(true)
    expect(workbook.baselineCapturedAt).toBe(T0)
    expect(workbook.counts).toEqual({ added: 1, changed: 2, removed: 1 })
    expect(covered.generatedAt).toBe(T0 + 25 * HOUR_MS)
    // changed (inv-002 +2, inv-005 +0), then the added row; the removed row is cut off.
    expect(workbook.highlights).toEqual([
      {
        kind: 'changed',
        id: 'inv-002',
        text: 'Café ☕ order',
        amountCents: '9007199254740995',
        deltaCents: '2',
      },
      {
        kind: 'changed',
        id: 'inv-005',
        text: expect.any(String),
        amountCents: '89900',
        deltaCents: '0',
      },
      {
        kind: 'added',
        id: 'inv-006',
        text: 'Whiteboard markers 🖊️',
        amountCents: '1250',
        deltaCents: null,
      },
    ])
  })

  it('reports windowCovered false when the oldest snapshot is younger than 24 hours', async () => {
    const db = freshDatabase()
    const folder = mkdtempSync(join(tmpdir(), 'nexuus-brief-folder-'))
    directories.push(folder)

    writeFileSync(join(folder, 'workbook.csv'), readFixture(baselineFolder))
    expect((await briefAt(db, folder, T0)).workbook).toEqual({ status: 'no-baseline' })

    writeFileSync(join(folder, 'workbook.csv'), readFixture(sampleFolder))
    const workbook = okWorkbook(await briefAt(db, folder, T0 + HOUR_MS))
    expect(workbook.windowCovered).toBe(false)
    expect(workbook.baselineCapturedAt).toBe(T0)
    expect(workbook.counts).toEqual({ added: 1, changed: 2, removed: 1 })
  })

  it('turns an unreadable workbook into an invalid section', async () => {
    const db = freshDatabase()
    const folder = mkdtempSync(join(tmpdir(), 'nexuus-brief-folder-'))
    directories.push(folder)
    writeFileSync(join(folder, 'workbook.csv'), 'id,text\na,b\n')

    expect((await briefAt(db, folder, T0)).workbook).toEqual({
      status: 'invalid',
      expectedPath: join(folder, 'workbook.csv'),
    })
  })
})

describe('composeBrief: mapped sales rows', () => {
  const cell = (display: string) => ({ display, canonical: display })
  const mappedRow = (deal: string, amount: string) => ({
    deal: cell(deal),
    region: cell('EU'),
    stage: cell('Open'),
    amount: cell(amount),
    close: cell('2026-03-03'),
  })

  it('turns a mapped changed row into a highlight with exact cents', () => {
    const brief = compose({
      ok: true,
      result: {
        mode: 'mapped',
        status: 'ok',
        baselineCapturedAt: BASELINE_AT,
        windowCovered: true,
        delta: {
          added: [],
          removed: [],
          changed: [{ before: mappedRow('Acme', '12000'), after: mappedRow('Acme', '15500.5') }],
        },
      },
    })
    const workbook = okWorkbook(brief)
    expect(workbook.counts).toEqual({ added: 0, changed: 1, removed: 0 })
    expect(workbook.highlights).toEqual([
      {
        kind: 'changed',
        id: 'Acme',
        text: 'Acme · EU · Open',
        amountCents: '1550050',
        deltaCents: '350050',
      },
    ])
    expect(briefSchema.parse(brief)).toEqual(brief)
  })

  it('carries a mapping refusal reason into the invalid section', () => {
    const brief = compose({
      ok: false,
      code: 'mapping_invalid',
      message: 'The mapped amount column ("Amount") has text where a number belongs.',
    })
    expect(brief.workbook).toMatchObject({
      status: 'invalid',
      reason: 'The mapped amount column ("Amount") has text where a number belongs.',
    })
  })
})

describe('composeBrief: over-cap legacy cents (negative control)', () => {
  it('shows canonical text and omits cents instead of expanding unbounded digits', () => {
    const huge = '9'.repeat(200)
    const brief = composeOk({
      added: [
        { id: 'big', text: 'huge row', amountCents: huge, updatedAt: '2026-03-03T07:00:00Z' },
      ],
      changed: [
        {
          before: {
            id: 'big',
            text: 'huge row',
            amountCents: huge,
            updatedAt: '2026-03-03T07:00:00Z',
          },
          after: {
            id: 'big',
            text: 'huge row',
            amountCents: huge,
            updatedAt: '2026-03-03T07:00:00Z',
          },
        },
      ],
    })
    const workbook = okWorkbook(brief)
    const added = workbook.highlights.find((h) => h.kind === 'added')
    expect(added?.amountCents).toBeUndefined()
    expect(added?.amountText).toBe(huge)
    const changed = workbook.highlights.find((h) => h.kind === 'changed')
    expect(changed?.amountCents).toBeUndefined()
    expect(changed?.deltaCents).toBeNull()
    expect(briefSchema.parse(brief)).toEqual(brief)
  })
})
