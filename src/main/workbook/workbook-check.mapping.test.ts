// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { checkWorkbookFolder } from './workbook-check'
import { WorkbookDeltaError, type WorkbookDeltaErrorCode } from './workbook-delta-service'

const { readRows } = vi.hoisted(() => ({ readRows: vi.fn() }))

vi.mock('./workbook-delta-service', async (original) => {
  const actual = await original<typeof import('./workbook-delta-service')>()
  return { ...actual, readWorkbookRows: readRows }
})

describe('checkWorkbookFolder: reader refusals', () => {
  it.each<[WorkbookDeltaErrorCode, unknown]>([
    ['no_data_source', { status: 'missing' }],
    ['file_missing', { status: 'missing' }],
    ['file_too_large', { status: 'invalid', reason: 'oversized' }],
    ['worker_failed', { status: 'invalid', reason: 'unreadable' }],
    ['invalid_csv', { status: 'invalid', reason: 'malformed' }],
  ])('maps %s to the row state', async (code, expected) => {
    readRows.mockRejectedValueOnce(new WorkbookDeltaError(code, 'refused'))

    expect(await checkWorkbookFolder('D:/data')).toEqual(expected)
  })

  it('treats any other read failure as unreadable', async () => {
    readRows.mockRejectedValueOnce(new Error('disk gone'))

    expect(await checkWorkbookFolder('D:/data')).toEqual({
      status: 'invalid',
      reason: 'unreadable',
    })
  })
})
