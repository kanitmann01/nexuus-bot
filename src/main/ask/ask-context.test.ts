// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { inboxItems, workbookSnapshots } from '../database/schema'
import { gatherAskContext } from './ask-context'

const T0 = Date.UTC(2026, 3, 1, 9)
const FALLBACK = 'Source name unavailable'
const dirs: string[] = []
const dbs: DatabaseHandle[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ask-context-'))
  dirs.push(dir)
  const db = openDatabase(dir)
  dbs.push(db)
  return { db, dir }
}
const row = (id: string, text: string) => ({
  id,
  text,
  amountCents: '1',
  updatedAt: '2026-03-01T00:00:00Z',
})
const OLD = Date.now() - 2 * 86_400_000
const seedWorkbook = (
  db: DatabaseHandle,
  dir: string,
  before: ReturnType<typeof row>[],
  after = before,
) => {
  db.orm
    .insert(workbookSnapshots)
    .values({ sourcePath: resolve(dir), capturedAt: OLD, rows: JSON.stringify(before) })
    .run()
  const csv = after.map((r) => `${r.id},${r.text},${r.amountCents},${r.updatedAt}`)
  writeFileSync(join(dir, 'workbook.csv'), `id,text,amount_cents,updated_at\n${csv.join('\n')}\n`)
}
const item = (id: string, title: string, at: number, read = false) => ({
  id,
  title,
  body: 'b',
  source: 'agent',
  receivedAt: new Date(at),
  read,
})
it('caps, orders, dedupes and names both readers safely', () => {
  const { db, dir } = setup()
  const before = Array.from({ length: 60 }, (_, i) => row(`r${i + 1}`, 'before'))
  seedWorkbook(
    db,
    dir,
    before,
    before.map((r) => row(r.id, 'changed')),
  )
  const specials: [string, string][] = [
    ['dup-a', 'Renewal'],
    ['dup-b', 'Renewal'],
    ['blank-id', '  \t '],
    ['path-id', 'notes/plan'],
    ['key-id', 'inbox:abc'],
  ]
  db.orm
    .insert(inboxItems)
    .values([
      ...Array.from({ length: 20 }, (_, i) => item(`n${i}`, `Item ${i}`, T0 + i)),
      ...specials.map(([id, title], i) => item(id, title, T0 + 20 + i)),
      item('read', 'Already read', T0 + 1000, true),
    ])
    .run()
  const context = gatherAskContext({ database: db, dataSourcePath: dir })
  const names = context.sources.map((source) => source.name)
  expect(context.text.match(/r\d+/g)).toHaveLength(50)
  expect(names.slice(0, 6)).toEqual([
    'workbook.csv',
    'inbox:abc',
    'notes/plan',
    FALLBACK,
    'Renewal',
    'Renewal',
  ])
  expect([names.length, names[20]]).toEqual([21, 'Item 5'])
  expect(names.some((name) => name.includes(dir) || name.includes(db.sqlite.name))).toBe(false)
  for (const id of ['dup-a', 'blank-id', 'path-id', 'key-id']) expect(names).not.toContain(id)
})
