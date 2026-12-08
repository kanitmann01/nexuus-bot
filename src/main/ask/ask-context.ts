import { join, resolve } from 'node:path'
import type { DatabaseHandle } from '../database/database'
import { listInboxItems } from '../database/inbox-repository'
import { readWorkbookDelta } from '../workbook/workbook-delta-service'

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
        ...workbook.delta.added,
        ...workbook.delta.removed,
        ...workbook.delta.changed.map((change) => change.after),
      ].slice(0, 50)
      if (rows.length) {
        lines.push(...rows.map((row) => `${row.id} | ${row.text} | ${row.amountCents}`))
        addSource(`workbook:${join(resolve(dataSourcePath), 'workbook.csv')}`, 'workbook.csv')
      }
    }
  } catch {
    // An unsuccessful workbook read is not a consumed source.
  }

  try {
    for (const item of listInboxItems(database)
      .filter((entry) => !entry.read)
      .slice(0, 20)) {
      const title = item.title.trim()
      lines.push(`${title} - ${item.body}`)
      const name =
        !title || /[/\\]/.test(title) || title.startsWith('inbox:')
          ? 'Source name unavailable'
          : title
      addSource(`inbox:${item.id}`, name)
    }
  } catch {
    // An unsuccessful inbox read is not a consumed source.
  }
  return { text: lines.join('\n'), sources }
}
