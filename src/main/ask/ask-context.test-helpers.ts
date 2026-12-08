// Shared scaffolding for the #40 context-reader tests (ask-context.test.ts and its review file).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach } from 'vitest'
import type { WorkbookRow } from '../../shared/workbook'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { inboxItems, workbookSnapshots } from '../database/schema'
import { gatherAskContext } from './ask-context'

export interface AskContext {
  text: string
  sources: { name: string }[]
}
export const DAY_MS = 86_400_000
export const FALLBACK = 'Source name unavailable'
export const T0 = Date.UTC(2026, 3, 1, 9, 0, 0)

const directories: string[] = []
const handles: DatabaseHandle[] = []
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})
export const freshDirectory = (prefix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  directories.push(directory)
  return directory
}
export const freshDatabase = (): DatabaseHandle => {
  const handle = openDatabase(freshDirectory('nexuus-ask-context-db-'))
  handles.push(handle)
  return handle
}

export const row = (id: string, text: string, amountCents = '1'): WorkbookRow => ({
  id,
  text,
  amountCents,
  updatedAt: '2026-03-01T00:00:00Z',
})
export const writeWorkbook = (directory: string, rows: WorkbookRow[]): void =>
  writeFileSync(
    join(directory, 'workbook.csv'),
    `${['id,text,amount_cents,updated_at', ...rows.map((r) => `${r.id},${r.text},${r.amountCents},${r.updatedAt}`)].join('\n')}\n`,
  )
/** A baseline older than the 24 h window keeps `readWorkbookDelta` at status 'ok'. */
export const seedBaseline = (database: DatabaseHandle, directory: string, rows: WorkbookRow[]) =>
  database.orm
    .insert(workbookSnapshots)
    .values({
      sourcePath: resolve(directory),
      capturedAt: Date.now() - 2 * DAY_MS,
      rows: JSON.stringify(rows),
    })
    .run()
export const inboxItem = (
  id: string,
  title: string,
  body: string,
  receivedAt: number,
  read = false,
): typeof inboxItems.$inferInsert => ({
  id,
  title,
  body,
  source: 'agent',
  receivedAt: new Date(receivedAt),
  read,
})
export const seedInbox = (database: DatabaseHandle, items: (typeof inboxItems.$inferInsert)[]) =>
  database.orm.insert(inboxItems).values(items).run()

export interface Fixture {
  files?: ((directory: string) => void) | undefined
  baseline?: ((database: DatabaseHandle, directory: string) => void) | undefined
  inbox?: ((database: DatabaseHandle) => void) | undefined
}
export type Check = (context: AskContext, directory: string, database: DatabaseHandle) => void

export const run = (fixture: Fixture) => {
  const database = freshDatabase()
  const directory = freshDirectory('nexuus-ask-context-source-')
  fixture.baseline?.(database, directory)
  fixture.files?.(directory)
  fixture.inbox?.(database)
  return { context: gatherAskContext({ database, dataSourcePath: directory }), directory, database }
}
export const names = (context: AskContext): string[] => context.sources.map((source) => source.name)
