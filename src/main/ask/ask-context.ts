import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import type { DatabaseHandle } from '../database/database'
import { listInboxItems } from '../database/inbox-repository'
import { readWorkbookDelta, WorkbookDeltaError } from '../workbook/workbook-delta-service'

/** Local read failures a context gather may tolerate; anything else is a bug and must surface. */
export const isAskContextError = (error: unknown): boolean =>
  error instanceof WorkbookDeltaError || error instanceof Database.SqliteError

const money = (cents: string): string => {
  const value = Number(cents)
  if (!Number.isFinite(value)) return cents
  const sign = value < 0 ? '-' : ''
  return `${sign}$${(Math.abs(value) / 100).toFixed(2)}`
}

export const gatherAskContext = ({
  database,
  dataSourcePath,
}: {
  database: DatabaseHandle
  dataSourcePath: string
}): { text: string; sources: { name: string }[] } => {
  const lines: string[] = []
  const sources: { name: string }[] = []
  const seen = new Set<string>()
  const addSource = (identity: string, name: string): void => {
    if (seen.has(identity)) return
    seen.add(identity)
    sources.push({ name })
  }

  try {
    const workbook = readWorkbookDelta({ db: database, dataSourcePath, now: Date.now() })
    if (workbook.status === 'ok') {
      const rows = [
        ...workbook.delta.added.map((row) => `${row.id} | ${row.text} | ${money(row.amountCents)}`),
        ...workbook.delta.changed.map(
          (change) =>
            `${change.after.id} | changed | ${change.before.text} (${money(change.before.amountCents)}) -> ${change.after.text} (${money(change.after.amountCents)})`,
        ),
        ...workbook.delta.removed.map(
          (row) => `${row.id} | removed | ${row.text} | ${money(row.amountCents)}`,
        ),
      ].slice(0, 50)
      if (rows.length) {
        lines.push(...rows)
        addSource(`workbook:${join(resolve(dataSourcePath), 'workbook.csv')}`, 'workbook.csv')
      }
    }
  } catch (error) {
    if (!(error instanceof WorkbookDeltaError)) throw error
    // An unsuccessful workbook read is not a consumed source.
  }

  try {
    for (const item of listInboxItems(database)
      .filter((entry) => !entry.read)
      .slice(0, 20)) {
      const title = item.title.trim()
      lines.push(`${title} - ${item.body}`)
      addSource(`inbox:${item.id}`, title || 'Source name unavailable')
    }
  } catch (error) {
    if (!(error instanceof Database.SqliteError)) throw error
    // An unsuccessful inbox read is not a consumed source.
  }
  return { text: lines.join('\n'), sources }
}
