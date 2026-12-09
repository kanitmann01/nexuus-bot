// @vitest-environment node
// Issue #37 rows 4 and 7: the main-side mapping the degraded Desk relies on.
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { briefSchema } from '../../shared/brief'
import { captureWorkbook, composeBrief } from '../brief/compose-brief'
import { MAX_WORKBOOK_BYTES, readWorkbookDelta } from './workbook-delta-service'

const fs = vi.hoisted(() => ({ stat: vi.fn(), read: vi.fn() }))
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  statSync: fs.stat,
  readFileSync: fs.read,
}))
const enoent = () => {
  throw Object.assign(new Error('gone'), { code: 'ENOENT' })
}
const at = join('/data', 'workbook.csv')

// [regression pinned, stat size, read behaviour, expected workbook section]
// biome-ignore format: one row per case
it.each([
  ['stat ok then ENOENT at read: stale changes or whole-call error', 10, enoent, { status: 'missing', reason: 'file_missing', expectedPath: at }],
  ['one byte over the ceiling: file_too_large stops mapping to invalid', MAX_WORKBOOK_BYTES + 1, () => '', { status: 'invalid', expectedPath: at }],
])('%s', (_regression, size, read, workbook) => {
  fs.stat.mockReturnValue({ size })
  fs.read.mockImplementation(read)
  const input = { db: {} as never, dataSourcePath: '/data', now: 1 }

  const brief = composeBrief({
    workbook: captureWorkbook(() => readWorkbookDelta(input)),
    inbox: [],
    dataSourcePath: '/data',
    now: 1,
  })

  expect(brief.workbook).toEqual(workbook)
  expect(briefSchema.parse(brief)).toEqual(brief)
})
