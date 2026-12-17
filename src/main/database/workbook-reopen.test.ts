// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readWorkbookDelta } from '../workbook/workbook-delta-service'
import { openDatabase } from './database'

it('reopens the database and shows only each workbook’s own edit after a same-time capture', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nexuus-workbook-reopen-'))
  const database = join(root, 'database')
  const capturedAt = Date.UTC(2026, 2, 3, 8)
  const later = capturedAt + 25 * 3_600_000
  const sources = ['north', 'south'] as const

  const writeWorkbook = (id: (typeof sources)[number], text: string) => {
    const directory = join(root, id)
    mkdirSync(directory, { recursive: true })
    writeFileSync(
      join(directory, 'workbook.csv'),
      `id,text,amount_cents,updated_at\n${id},${text},100,2026-03-01T09:00:00Z\n`,
    )
    return directory
  }

  try {
    const initial = openDatabase(database)
    try {
      for (const id of sources) {
        await readWorkbookDelta({
          db: initial,
          dataSourcePath: writeWorkbook(id, `${id} saved`),
          now: capturedAt,
        })
      }
    } finally {
      initial.close()
    }

    const reopened = openDatabase(database)
    try {
      for (const id of sources) {
        const delta = await readWorkbookDelta({
          db: reopened,
          dataSourcePath: writeWorkbook(id, `${id} edited`),
          now: later,
        })
        expect(delta, `delta for ${id} after reopening`).toMatchObject({
          status: 'ok',
          baselineCapturedAt: capturedAt,
          windowCovered: true,
          delta: {
            added: [],
            removed: [],
            changed: [{ before: { id, text: `${id} saved` }, after: { id, text: `${id} edited` } }],
          },
        })
      }
    } finally {
      reopened.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
