import { describe, expect, it } from 'vitest'
import { IPC_CHANNELS } from './ipc-channels'
import { ipcErrorCodeSchema } from './ipc-contract'
import { workbookDeltaResultSchema, workbookRowSchema } from './workbook'

const validRow = {
  id: 'inv-001',
  text: 'Office chairs, ergonomic',
  amountCents: '125000',
  updatedAt: '2026-03-01T09:00:00Z',
}

describe('workbook contract', () => {
  it('names the IPC channel workbook:delta', () => {
    expect(IPC_CHANNELS.workbookDelta).toBe('workbook:delta')
  })

  it('declares typed IPC error codes for the three workbook failures', () => {
    for (const code of [
      'WORKBOOK_NO_DATA_SOURCE',
      'WORKBOOK_FILE_MISSING',
      'WORKBOOK_INVALID',
    ] as const) {
      expect(ipcErrorCodeSchema.safeParse(code).success).toBe(true)
    }
  })

  it('accepts a valid row, including amounts beyond 2^53 and negatives', () => {
    expect(workbookRowSchema.safeParse(validRow).success).toBe(true)
    expect(
      workbookRowSchema.safeParse({ ...validRow, amountCents: '9007199254740993' }).success,
    ).toBe(true)
    expect(workbookRowSchema.safeParse({ ...validRow, amountCents: '-4550' }).success).toBe(true)
  })

  it.each([
    ['a numeric amount', { amountCents: 125000 }],
    ['a decimal amount', { amountCents: '12.50' }],
    ['an empty amount', { amountCents: '' }],
    ['a non-UTC timestamp', { updatedAt: '2026-03-01T09:00:00+01:00' }],
    ['a date-only timestamp', { updatedAt: '2026-03-01' }],
    ['a missing id', { id: undefined }],
  ])('rejects a row with %s', (_name, overrides) => {
    expect(workbookRowSchema.safeParse({ ...validRow, ...overrides }).success).toBe(false)
  })

  it('validates a full result and rejects an unknown status', () => {
    const result = {
      status: 'ok',
      baselineCapturedAt: 1772524800000,
      windowCovered: true,
      delta: {
        added: [validRow],
        removed: [],
        changed: [{ before: validRow, after: { ...validRow, text: 'x' } }],
      },
    }

    expect(workbookDeltaResultSchema.safeParse(result).success).toBe(true)
    expect(
      workbookDeltaResultSchema.safeParse({ ...result, baselineCapturedAt: null }).success,
    ).toBe(true)
    expect(workbookDeltaResultSchema.safeParse({ ...result, status: 'maybe' }).success).toBe(false)
    expect(workbookDeltaResultSchema.safeParse({ ...result, delta: { added: [] } }).success).toBe(
      false,
    )
  })
})
