import { describe, expect, it } from 'vitest'
import type { Brief } from './brief'
import { deriveDeskHealth, deskHealthLabel } from './desk-health'

const healthyBrief: Brief = {
  generatedAt: 1,
  workbook: { status: 'no-baseline' },
  inbox: { unreadCount: 0, items: [] },
}

const briefWithWorkbook = (workbook: Brief['workbook']): Brief => ({
  ...healthyBrief,
  workbook,
})

const INVALID = briefWithWorkbook({ status: 'invalid', expectedPath: 'C:/desk/workbook.csv' })
const MISSING_FILE = briefWithWorkbook({
  status: 'missing',
  reason: 'file_missing',
  expectedPath: 'C:/desk/workbook.csv',
})
const NO_DATA_SOURCE = briefWithWorkbook({
  status: 'missing',
  reason: 'no_data_source',
  expectedPath: 'C:/desk/workbook.csv',
})

describe('deriveDeskHealth', () => {
  it('is healthy when the brief answered and every workbook state is readable', () => {
    expect(deriveDeskHealth({ brief: healthyBrief, error: null })).toEqual({ status: 'healthy' })
  })

  it('is blocked when the workbook cannot be parsed', () => {
    expect(deriveDeskHealth({ brief: INVALID, error: null })).toEqual({
      status: 'blocked',
      reason: 'workbook',
    })
  })

  it('is blocked when no data source is set', () => {
    expect(deriveDeskHealth({ brief: NO_DATA_SOURCE, error: null })).toEqual({
      status: 'blocked',
      reason: 'data-source',
    })
  })

  it('is blocked when the workbook file is missing', () => {
    expect(deriveDeskHealth({ brief: MISSING_FILE, error: null })).toEqual({
      status: 'blocked',
      reason: 'workbook',
    })
  })

  it('is blocked when the inbox store is known to be unreachable', () => {
    expect(deriveDeskHealth({ brief: null, error: { code: 'INBOX_UNAVAILABLE' } })).toEqual({
      status: 'blocked',
      reason: 'inbox',
    })
  })

  it('stays unknown before a brief and for a failure that names no source', () => {
    expect(deriveDeskHealth({ brief: null, error: null })).toEqual({ status: 'unknown' })
    expect(deriveDeskHealth({ brief: null, error: { code: 'INTERNAL' } })).toEqual({
      status: 'unknown',
    })
    expect(deriveDeskHealth({ brief: null, error: { code: 'UNTRUSTED_SENDER' } })).toEqual({
      status: 'unknown',
    })
  })

  it('moves healthy -> blocked -> healthy as the same desk changes', () => {
    const read = (brief: Brief | null): string => deriveDeskHealth({ brief, error: null }).status

    expect(read(healthyBrief)).toBe('healthy')
    expect(read(INVALID)).toBe('blocked')
    expect(read(healthyBrief)).toBe('healthy')
  })

  it('names the broken part for the face tooltip', () => {
    expect(deskHealthLabel({ status: 'blocked', reason: 'data-source' })).toBe(
      'Data folder unavailable',
    )
    expect(deskHealthLabel({ status: 'blocked', reason: 'workbook' })).toBe('Workbook unavailable')
    expect(deskHealthLabel({ status: 'blocked', reason: 'inbox' })).toBe('Inbox unavailable')
    expect(deskHealthLabel({ status: 'healthy' })).toBeUndefined()
    expect(deskHealthLabel({ status: 'unknown' })).toBeUndefined()
  })
})
