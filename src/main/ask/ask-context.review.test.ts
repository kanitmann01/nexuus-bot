// @vitest-environment node
// Checker-authored review tests for #40 (D78). Each row names the guarantee it closes; they were
// added because mutating the reader left the locked suite green.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkbookRow } from '../../shared/workbook'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { inboxItems, workbookSnapshots } from '../database/schema'
import { gatherAskContext } from './ask-context'

const DAY_MS = 86_400_000
const T0 = Date.UTC(2026, 3, 1, 9, 0, 0)
const FALLBACK = 'Source name unavailable'
const dirs: string[] = []
const handles: DatabaseHandle[] = []
const fresh = (prefix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(directory)
  return directory
}
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of dirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const row = (id: string, text: string, amount = '1'): WorkbookRow => ({
  id,
  text,
  amountCents: amount,
  updatedAt: '2026-03-01T00:00:00Z',
})
const setup = (): { db: DatabaseHandle; dir: string } => {
  const db = openDatabase(fresh('nexuus-review-db-'))
  handles.push(db)
  return { db, dir: fresh('nexuus-private-folder-') }
}
const workbook = (db: DatabaseHandle, dir: string, before: WorkbookRow[], after: WorkbookRow[]) => {
  db.orm
    .insert(workbookSnapshots)
    .values({
      sourcePath: resolve(dir),
      capturedAt: Date.now() - 2 * DAY_MS,
      rows: JSON.stringify(before),
    })
    .run()
  writeFileSync(
    join(dir, 'workbook.csv'),
    `${['id,text,amount_cents,updated_at', ...after.map((r) => `${r.id},${r.text},${r.amountCents},${r.updatedAt}`)].join('\n')}\n`,
  )
}
const inbox = (db: DatabaseHandle, items: [string, string, number, boolean?][]): void => {
  db.orm
    .insert(inboxItems)
    .values(
      items.map(([id, title, at, read = false]) => ({
        id,
        title,
        body: 'body',
        source: 'agent',
        receivedAt: new Date(at),
        read,
      })),
    )
    .run()
}
const names = (c: { sources: { name: string }[] }): string[] => c.sources.map((s) => s.name)

describe('gatherAskContext (review): names', () => {
  it('uses the trimmed title as the display name', () => {
    // pins: a padded inbox title shown untrimmed (D78 "trimmed item title")
    const { db, dir } = setup()
    inbox(db, [['a', '  Renewal \t', T0]])
    expect(names(gatherAskContext({ database: db, dataSourcePath: dir }))).toEqual(['Renewal'])
  })

  it.each([
    ['a POSIX absolute path', '/Users/someone/plan.txt'],
    ['a relative path', 'notes/plan'],
    ['a Windows path', 'C:\\Users\\someone\\plan.txt'],
    ['a backslash-only path', 'dir\\plan'],
    ['an inbox identity', 'inbox:abc-123'],
    ['a padded inbox identity', '  inbox:abc-123  '],
  ])('%s as a title becomes the exact fallback, never the raw value', (_name, title) => {
    // pins: a path or `inbox:` identity leaking through a title into the display name
    const { db, dir } = setup()
    inbox(db, [['abc-123', title, T0]])
    const context = gatherAskContext({ database: db, dataSourcePath: dir })
    expect(context.sources).toEqual([{ name: FALLBACK }])
  })

  it('never names the data-source folder, an absolute path, or a CSV cell path', () => {
    // pins: a workbook source name derived from the folder or a row cell; row text itself is context
    const { db, dir } = setup()
    const secret = '/Users/someone/private/payroll.xlsx'
    workbook(db, dir, [row('r1', 'before')], [row('r1', secret)])
    inbox(db, [['abc-123', 'Renewal', T0]])
    const context = gatherAskContext({ database: db, dataSourcePath: dir })

    expect(context.text).toContain(secret) // allowed model context (D78/A1)
    expect(names(context)).toEqual(['workbook.csv', 'Renewal'])
    for (const name of names(context)) {
      expect(name).not.toContain(basename(dir))
      expect(name).not.toContain(secret)
      expect(name).not.toMatch(/[/\\]|^inbox:/)
    }
    expect(JSON.stringify(context.sources)).not.toContain('abc-123')
    expect(context.text).not.toContain(resolve(dir))
    expect(context.text).not.toContain('inbox:')
    expect(context.text).not.toContain('abc-123')
  })
})

describe('gatherAskContext (review): what counts as consumed', () => {
  it('an ok but unchanged workbook is not a consumed source', () => {
    // pins: an empty delta listing workbook.csv although no row reached the prompt
    const { db, dir } = setup()
    const same = [row('r1', 'Alpha'), row('r2', 'Beta')]
    workbook(db, dir, same, same)
    expect(gatherAskContext({ database: db, dataSourcePath: dir })).toEqual({
      text: '',
      sources: [],
    })
  })

  it('the inbox cap counts unread items: read items newer than the cap do not consume it', () => {
    // pins: slicing to 20 before filtering unread (20 newest read items hide 5 unread ones)
    const { db, dir } = setup()
    inbox(db, [
      ...Array.from({ length: 20 }, (_, i): [string, string, number, boolean] => [
        `read${i}`,
        `Read ${i}`,
        T0 + 10_000 + i,
        true,
      ]),
      ...Array.from({ length: 5 }, (_, i): [string, string, number, boolean] => [
        `unread${i}`,
        `Unread ${i}`,
        T0 + i,
        false,
      ]),
    ])
    const context = gatherAskContext({ database: db, dataSourcePath: dir })
    expect(names(context)).toEqual(['Unread 4', 'Unread 3', 'Unread 2', 'Unread 1', 'Unread 0'])
  })

  it('the workbook cap counts changed rows, not CSV rows', () => {
    // pins: capping the CSV before diffing (a change on row 150 of 200 must still be consumed)
    const { db, dir } = setup()
    const before = Array.from({ length: 200 }, (_, i) => row(`r${String(i).padStart(3, '0')}`, 'x'))
    const after = before.map((r) => (r.id === 'r150' ? row('r150', 'changed far down') : r))
    workbook(db, dir, before, after)
    const context = gatherAskContext({ database: db, dataSourcePath: dir })
    expect(context.text).toContain('changed far down')
    expect(context.text.split('\n')).toHaveLength(1)
    expect(names(context)).toEqual(['workbook.csv'])
  })

  it('a failing inbox read contributes nothing but keeps the workbook', () => {
    // pins: an inbox read error escaping the reader (failed ask) or becoming a fake source
    const { db, dir } = setup()
    workbook(db, dir, [row('r1', 'before')], [row('r1', 'after')])
    const broken = new Proxy(db, {
      get: (target, key) =>
        key === 'orm'
          ? new Proxy(target.orm, {
              get: (orm, method) => {
                if (method === 'select')
                  return () => {
                    throw new Error('inbox unavailable')
                  }
                const value = Reflect.get(orm, method)
                return typeof value === 'function' ? value.bind(orm) : value
              },
            })
          : Reflect.get(target, key),
    })
    const context = gatherAskContext({ database: broken, dataSourcePath: dir })
    expect(names(context)).toEqual(['workbook.csv'])
  })
})
