// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { WorkbookRow } from '../../shared/workbook'
import { DATABASE_FILE_NAME, openDatabase } from '../database/database'
import { readWorkbookDelta } from './workbook-delta-service'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const TS = '2026-03-01T09:00:00Z'
const rows: WorkbookRow[] = [
  { id: 'a', text: 'Café ☕', amountCents: '9007199254740993', updatedAt: TS },
  { id: 'b', text: 'two, 2', amountCents: '-5', updatedAt: TS },
]

it('a relaunched process reads back the same workbook values', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-relaunch-'))
  directories.push(directory)
  const source = join(directory, 'source')
  mkdirSync(source)
  const database = openDatabase(directory)
  writeFileSync(
    join(source, 'workbook.csv'),
    `id,text,amount_cents,updated_at\n${rows
      .map((row) => `${row.id},"${row.text}",${row.amountCents},${row.updatedAt}`)
      .join('\n')}\n`,
  )
  await readWorkbookDelta({ db: database, dataSourcePath: source, now: 1 })
  database.close()

  // A new process opens the same app data folder; it must see the same rows.
  const script = `
    const Database = require('better-sqlite3')
    const db = new Database(process.argv[1], { readonly: true })
    const stored = db.prepare('SELECT rows FROM workbook_snapshots ORDER BY captured_at').all()
    process.stdout.write(JSON.stringify(stored.map((entry) => JSON.parse(entry.rows))))
  `
  const output = execFileSync(
    process.execPath,
    ['-e', script, join(directory, DATABASE_FILE_NAME)],
    { encoding: 'utf8', cwd: process.cwd() },
  )

  expect(JSON.parse(output)).toEqual([rows])
})
