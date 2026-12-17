// @vitest-environment node
// Issue #37 rows 4 and 7: the main-side mapping the degraded Desk relies on.
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { briefSchema } from '../../shared/brief'
import { captureWorkbook, composeBrief } from '../brief/compose-brief'
import { MAX_WORKBOOK_CSV_BYTES, readWorkbookDelta } from './workbook-delta-service'

const fs = vi.hoisted(() => ({ stat: vi.fn(), read: vi.fn() }))
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  statSync: fs.stat,
}))
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof import('node:fs/promises')>()),
  readFile: fs.read,
}))
const enoent = () => {
  throw Object.assign(new Error('gone'), { code: 'ENOENT' })
}
const at = join('/data', 'workbook.csv')

// [regression pinned, stat size, read behaviour, expected workbook section]
// biome-ignore format: one row per case
it.each([
  ['stat ok then ENOENT at read: stale changes or whole-call error', 10, enoent, { status: 'missing', reason: 'file_missing', expectedPath: at }],
  ['one byte over the ceiling: file_too_large stops mapping to invalid', MAX_WORKBOOK_CSV_BYTES + 1, () => '', { status: 'invalid', expectedPath: at }],
])('%s', async (_regression, size, read, workbook) => {
  fs.stat.mockReturnValue({ size, isFile: () => true })
  fs.read.mockImplementation(read)
  const orm = {
    select: () => ({ from: () => ({ where: () => ({ get: () => undefined }) }) }),
    transaction: <T>(fn: (tx: unknown) => T): T => fn(orm),
  }
  const input = { db: { orm } as never, dataSourcePath: '/data', now: 1 }

  const brief = composeBrief({
    workbook: await captureWorkbook(() => readWorkbookDelta(input)),
    inbox: [],
    dataSourcePath: '/data',
    now: 1,
  })

  expect(brief.workbook).toEqual(workbook)
  expect(briefSchema.parse(brief)).toEqual(brief)
})
