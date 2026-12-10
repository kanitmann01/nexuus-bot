import { describe, expect, it } from 'vitest'
import type { Brief } from './brief'
import { deriveDeskHealth, deskHealthLabel, deskHealthText } from './desk-health'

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
const MISSING_WITH_BASELINE = briefWithWorkbook({
  status: 'missing',
  reason: 'file_missing',
  expectedPath: 'C:/desk/workbook.csv',
  hadBaseline: true,
})
const NO_DATA_SOURCE = briefWithWorkbook({
  status: 'missing',
  reason: 'no_data_source',
  expectedPath: 'C:/desk/workbook.csv',
})

describe('deriveDeskHealth', () => {
  it('is healthy when the brief answered with a readable workbook', () => {
    expect(deriveDeskHealth({ brief: healthyBrief, error: null })).toEqual({ status: 'healthy' })
  })

  it('is blocked when the workbook cannot be parsed', () => {
    expect(deriveDeskHealth({ brief: INVALID, error: null })).toEqual({
      status: 'blocked',
      reason: 'workbook',
    })
  })

  it('is a first look, not blocked, when no workbook is there yet', () => {
    expect(deriveDeskHealth({ brief: MISSING_FILE, error: null })).toEqual({ status: 'first-look' })
    expect(deriveDeskHealth({ brief: NO_DATA_SOURCE, error: null })).toEqual({
      status: 'first-look',
    })
  })

  it('is blocked when a source that had a baseline has gone missing', () => {
    expect(deriveDeskHealth({ brief: MISSING_WITH_BASELINE, error: null })).toEqual({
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

  it('names the broken part for the face tooltip and the rail text', () => {
    expect(deskHealthLabel({ status: 'blocked', reason: 'workbook' })).toBe('Workbook unavailable')
    expect(deskHealthLabel({ status: 'blocked', reason: 'inbox' })).toBe('Inbox unavailable')
    expect(deskHealthLabel({ status: 'healthy' })).toBeUndefined()
    expect(deskHealthLabel({ status: 'first-look' })).toBeUndefined()
    expect(deskHealthLabel({ status: 'unknown' })).toBeUndefined()

    expect(deskHealthText({ status: 'healthy' })).toBeNull()
    expect(deskHealthText({ status: 'first-look' })).toBe('First look: no workbook yet.')
    expect(deskHealthText({ status: 'unknown' })).toBeNull()
    expect(deskHealthText({ status: 'blocked', reason: 'inbox' })).toBe(
      'Desk needs attention: Inbox unavailable.',
    )
  })
})
