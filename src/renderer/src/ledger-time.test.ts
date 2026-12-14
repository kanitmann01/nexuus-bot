import { describe, expect, it } from 'vitest'
import { ledgerTime, outcomeLabel, purposeLabel } from './ledger-time'

const now = Date.parse('2026-01-02T12:00:00.000Z')
const ago = (ms: number) => now - ms

describe('ledgerTime', () => {
  it.each([
    [ago(5_000), 'just now'],
    [ago(60_000), '1 minute ago'],
    [ago(2 * 60 * 60_000), '2 hours ago'],
    [ago(26 * 60 * 60_000), '1 day ago'],
    [now + 3 * 60_000, 'in 3 minutes'],
  ])('words %i as %s', (value, expected) => {
    expect(ledgerTime(value, now)).toBe(expected)
  })

  it('falls back to a plain date once a week has passed', () => {
    expect(ledgerTime(Date.parse('2025-11-20T08:00:00.000Z'), now)).toBe('2025-11-20')
  })

  it('never shows a date built from an unusable timestamp', () => {
    expect(ledgerTime(8640000000000001, now)).toBe('Invalid time')
    expect(ledgerTime(Number.NaN, now)).toBe('Invalid time')
  })
})

describe('outcomeLabel', () => {
  it('names the stored outcomes and keeps an unknown one', () => {
    expect(outcomeLabel('complete')).toBe('Complete')
    expect(outcomeLabel('interrupted')).toBe('Interrupted')
    expect(outcomeLabel('in_progress')).toBe('In progress')
    expect(outcomeLabel('new-outcome')).toBe('new-outcome')
  })
})

describe('purposeLabel', () => {
  it('names the stored purposes and keeps an unknown one', () => {
    expect(purposeLabel('ask')).toBe('Ask')
    expect(purposeLabel('model_chat')).toBe('Model chat')
    expect(purposeLabel('memory')).toBe('Memory')
    expect(purposeLabel('brief')).toBe('Brief')
    expect(purposeLabel('calendar')).toBe('Calendar')
    expect(purposeLabel('new-purpose')).toBe('new-purpose')
  })
})
