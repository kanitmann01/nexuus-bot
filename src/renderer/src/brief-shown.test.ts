import { describe, expect, it } from 'vitest'
import type { Brief } from '../../shared/brief'
import { briefShownEntries } from './brief-shown'

const brief = (overrides: Partial<Brief> = {}): Brief => ({
  generatedAt: 1_772_611_200_000,
  workbook: {
    status: 'ok',
    baselineCapturedAt: 1_772_600_000_000,
    windowCovered: true,
    counts: { added: 1, changed: 1, removed: 1 },
    highlights: [
      { kind: 'changed', id: 'row-1', text: 'Acme', amountCents: '100', deltaCents: '1' },
      { kind: 'added', id: 'row-2', text: 'Beta', amountCents: '200', deltaCents: null },
      { kind: 'removed', id: 'row-3', text: 'Gamma', amountCents: '300', deltaCents: null },
    ],
  },
  inbox: {
    unreadCount: 2,
    items: [
      { id: 'm-1', title: 'One · 日本語', source: 'E2E', receivedAt: 1 },
      { id: 'm-2', title: 'Two 👍', source: 'E2E', receivedAt: 2 },
    ],
  },
  ...overrides,
})

describe('briefShownEntries', () => {
  it('is empty with no brief', () => {
    expect(briefShownEntries(null)).toEqual([])
  })

  it('names every workbook highlight and inbox item the brief shows', () => {
    expect(briefShownEntries(brief())).toEqual([
      'workbook:changed:row-1',
      'workbook:added:row-2',
      'workbook:removed:row-3',
      'mail:m-1',
      'mail:m-2',
    ])
  })

  it.each(['missing', 'invalid', 'no-baseline'] as const)(
    'keeps only the inbox when the workbook is %s',
    (status) => {
      const workbook =
        status === 'missing'
          ? ({ status, reason: 'no_data_source', expectedPath: '/x' } as const)
          : status === 'invalid'
            ? ({ status, expectedPath: '/x' } as const)
            : ({ status } as const)
      expect(briefShownEntries(brief({ workbook }))).toEqual(['mail:m-1', 'mail:m-2'])
    },
  )
})
