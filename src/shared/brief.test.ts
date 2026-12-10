import { describe, expect, it } from 'vitest'
import {
  type Brief,
  briefCountsSchema,
  briefHighlightSchema,
  briefInboxItemSchema,
  briefInboxSchema,
  briefSchema,
  briefWorkbookSchema,
} from './brief'
import type { DeskApi } from './desk-api'
import {
  briefGetRequestSchema,
  briefIpcResultSchema,
  IPC_CHANNELS,
  ipcErrorCodeSchema,
} from './ipc-contract'

type OkWorkbook = Extract<Brief['workbook'], { status: 'ok' }>
type Highlight = OkWorkbook['highlights'][number]
type InboxItem = Brief['inbox']['items'][number]

const highlight: Highlight = {
  kind: 'changed',
  id: 'inv-002',
  text: 'Cafe order',
  amountCents: '9007199254740995',
  deltaCents: '2',
}

const inboxItem: InboxItem = {
  id: 'welcome',
  title: 'Welcome to Nexuus',
  source: 'Nexuus',
  receivedAt: 1_767_000_000_000,
}

const okWorkbook: OkWorkbook = {
  status: 'ok',
  baselineCapturedAt: 1_772_524_800_000,
  windowCovered: true,
  counts: { added: 1, changed: 2, removed: 3 },
  highlights: [highlight],
}

const brief: Brief = {
  generatedAt: 1_772_611_200_000,
  workbook: okWorkbook,
  inbox: { unreadCount: 1, items: [inboxItem] },
}

describe('the brief:get channel', () => {
  it('is named brief:get', () => {
    expect(IPC_CHANNELS.briefGet).toBe('brief:get')
  })

  it('types window.desk with getBrief returning the typed envelope', () => {
    // A compile-time check run by `tsc`: the preload API has the method.
    const method: DeskApi['getBrief'] = async () => ({ ok: true, data: brief })
    expect(typeof method).toBe('function')
  })
})

describe('briefGetRequestSchema', () => {
  it('accepts only the empty object', () => {
    expect(briefGetRequestSchema.safeParse({}).success).toBe(true)
  })

  it.each([
    ['an extra key', { now: 1 }],
    ['a string', 'now'],
    ['a number', 42],
    ['an array', []],
    ['null', null],
    ['undefined', undefined],
  ])('rejects %s', (_name, payload) => {
    expect(briefGetRequestSchema.safeParse(payload).success).toBe(false)
  })
})

describe('briefSchema', () => {
  it.each([
    [
      'missing (no data source)',
      { status: 'missing', reason: 'no_data_source', expectedPath: '/data/workbook.csv' },
    ],
    [
      'missing (file missing)',
      { status: 'missing', reason: 'file_missing', expectedPath: '/data/workbook.csv' },
    ],
    [
      'missing with a recorded baseline',
      {
        status: 'missing',
        reason: 'file_missing',
        expectedPath: '/data/workbook.csv',
        hadBaseline: true,
      },
    ],
    ['invalid', { status: 'invalid', expectedPath: '/data/workbook.csv' }],
    ['no-baseline', { status: 'no-baseline' }],
    ['ok', okWorkbook],
    [
      'ok with no highlights and windowCovered false',
      {
        status: 'ok',
        baselineCapturedAt: 0,
        windowCovered: false,
        counts: { added: 0, changed: 0, removed: 0 },
        highlights: [],
      },
    ],
  ])('accepts the %s workbook variant', (_name, workbook) => {
    expect(briefSchema.safeParse({ ...brief, workbook }).success).toBe(true)
  })

  it('accepts an empty inbox', () => {
    expect(briefSchema.safeParse({ ...brief, inbox: { unreadCount: 0, items: [] } }).success).toBe(
      true,
    )
  })

  it('round-trips the parsed value unchanged', () => {
    expect(briefSchema.parse(brief)).toEqual(brief)
  })

  it.each([
    ['an unknown status', { status: 'stale' }],
    ['a missing variant without a reason', { status: 'missing', expectedPath: '/x' }],
    [
      'a missing variant with an unknown reason',
      { status: 'missing', reason: 'locked', expectedPath: '/x' },
    ],
    ['a missing variant without expectedPath', { status: 'missing', reason: 'file_missing' }],
    ['an invalid variant without expectedPath', { status: 'invalid' }],
    ['an ok variant without windowCovered', { ...okWorkbook, windowCovered: undefined }],
    ['an ok variant with a string windowCovered', { ...okWorkbook, windowCovered: 'yes' }],
    ['an ok variant with a null baselineCapturedAt', { ...okWorkbook, baselineCapturedAt: null }],
    [
      'an ok variant with a fractional baselineCapturedAt',
      { ...okWorkbook, baselineCapturedAt: 1.5 },
    ],
    [
      'an ok variant with an unsafe baselineCapturedAt',
      { ...okWorkbook, baselineCapturedAt: 2 ** 53 },
    ],
    ['an ok variant without counts', { ...okWorkbook, counts: undefined }],
    ['an ok variant without highlights', { ...okWorkbook, highlights: undefined }],
  ])('rejects %s', (_name, workbook) => {
    expect(briefSchema.safeParse({ ...brief, workbook }).success).toBe(false)
  })

  it('rejects a brief without generatedAt, with a fractional or unsafe one', () => {
    expect(briefSchema.safeParse({ ...brief, generatedAt: undefined }).success).toBe(false)
    expect(briefSchema.safeParse({ ...brief, generatedAt: 1.5 }).success).toBe(false)
    expect(briefSchema.safeParse({ ...brief, generatedAt: 2 ** 53 }).success).toBe(false)
    expect(briefSchema.safeParse({ ...brief, generatedAt: '1772611200000' }).success).toBe(false)
  })

  it('rejects a brief without a workbook or inbox section', () => {
    expect(briefSchema.safeParse({ ...brief, workbook: undefined }).success).toBe(false)
    expect(briefSchema.safeParse({ ...brief, inbox: undefined }).success).toBe(false)
  })
})

describe('briefHighlightSchema', () => {
  it.each(['changed', 'added', 'removed'])('accepts the %s kind', (kind) => {
    expect(briefHighlightSchema.safeParse({ ...highlight, kind, deltaCents: null }).success).toBe(
      true,
    )
  })

  it('rejects an unknown kind', () => {
    expect(briefHighlightSchema.safeParse({ ...highlight, kind: 'moved' }).success).toBe(false)
  })

  it.each(['-12345678901234567890', '12345678901234567890123456789', '0', '-5', '007'])(
    'accepts the decimal integer string %s for amountCents and deltaCents',
    (value) => {
      expect(
        briefHighlightSchema.safeParse({ ...highlight, amountCents: value, deltaCents: value })
          .success,
      ).toBe(true)
    },
  )

  it.each([
    ['a Number', 12345],
    ['a decimal', '12.50'],
    ['an empty string', ''],
    ['a plus sign', '+5'],
    ['an exponent', '1e3'],
    ['a leading space', ' 5'],
    ['a trailing newline', '5\n'],
    ['a lone minus', '-'],
    ['a thousands separator', '1,000'],
    ['null', null],
  ])('rejects %s as amountCents', (_name, amountCents) => {
    expect(briefHighlightSchema.safeParse({ ...highlight, amountCents }).success).toBe(false)
  })

  it.each([
    ['a Number', 2],
    ['a decimal', '1.5'],
    ['an empty string', ''],
    ['a plus sign', '+2'],
    ['undefined', undefined],
  ])('rejects %s as deltaCents', (_name, deltaCents) => {
    expect(briefHighlightSchema.safeParse({ ...highlight, deltaCents }).success).toBe(false)
  })

  it('accepts a null deltaCents', () => {
    expect(briefHighlightSchema.safeParse({ ...highlight, deltaCents: null }).success).toBe(true)
  })

  it('rejects a highlight without id or text', () => {
    expect(briefHighlightSchema.safeParse({ ...highlight, id: undefined }).success).toBe(false)
    expect(briefHighlightSchema.safeParse({ ...highlight, text: undefined }).success).toBe(false)
  })
})

describe('briefWorkbookSchema highlights', () => {
  const withHighlights = (count: number) => ({
    ...okWorkbook,
    highlights: Array.from({ length: count }, (_, index) => ({ ...highlight, id: `r${index}` })),
  })

  it.each([0, 1, 2, 3])('accepts %i highlights', (count) => {
    expect(briefWorkbookSchema.safeParse(withHighlights(count)).success).toBe(true)
  })

  it.each([4, 5, 50])('rejects %i highlights', (count) => {
    expect(briefWorkbookSchema.safeParse(withHighlights(count)).success).toBe(false)
  })
})

describe('briefCountsSchema', () => {
  it('accepts zero and positive integers', () => {
    expect(briefCountsSchema.safeParse({ added: 0, changed: 7, removed: 120 }).success).toBe(true)
  })

  it.each([
    ['a negative added', { added: -1, changed: 0, removed: 0 }],
    ['a negative changed', { added: 0, changed: -1, removed: 0 }],
    ['a negative removed', { added: 0, changed: 0, removed: -1 }],
    ['a fractional count', { added: 0.5, changed: 0, removed: 0 }],
    ['a string count', { added: '1', changed: 0, removed: 0 }],
    ['a missing count', { added: 0, changed: 0 }],
  ])('rejects %s', (_name, counts) => {
    expect(briefCountsSchema.safeParse(counts).success).toBe(false)
  })
})

describe('briefInboxSchema', () => {
  it('accepts up to three items', () => {
    for (const count of [0, 1, 2, 3]) {
      const items = Array.from({ length: count }, (_, index) => ({ ...inboxItem, id: `i${index}` }))
      expect(briefInboxSchema.safeParse({ unreadCount: 9, items }).success).toBe(true)
    }
  })

  it('rejects four items', () => {
    const items = Array.from({ length: 4 }, (_, index) => ({ ...inboxItem, id: `i${index}` }))
    expect(briefInboxSchema.safeParse({ unreadCount: 4, items }).success).toBe(false)
  })

  it.each([
    ['a negative unreadCount', { unreadCount: -1, items: [] }],
    ['a fractional unreadCount', { unreadCount: 1.5, items: [] }],
    ['a missing unreadCount', { items: [] }],
    ['missing items', { unreadCount: 0 }],
  ])('rejects %s', (_name, inbox) => {
    expect(briefInboxSchema.safeParse(inbox).success).toBe(false)
  })
})

describe('briefInboxItemSchema', () => {
  it('accepts the four fields', () => {
    expect(briefInboxItemSchema.safeParse(inboxItem).success).toBe(true)
  })

  it.each([
    ['id', { ...inboxItem, id: undefined }],
    ['title', { ...inboxItem, title: undefined }],
    ['source', { ...inboxItem, source: undefined }],
    ['receivedAt', { ...inboxItem, receivedAt: undefined }],
    ['a fractional receivedAt', { ...inboxItem, receivedAt: 1.5 }],
    ['an unsafe receivedAt', { ...inboxItem, receivedAt: 2 ** 53 }],
  ])('rejects an item without a valid %s', (_name, item) => {
    expect(briefInboxItemSchema.safeParse(item).success).toBe(false)
  })
})

describe('briefIpcResultSchema', () => {
  it('accepts a successful envelope carrying a brief', () => {
    expect(briefIpcResultSchema.safeParse({ ok: true, data: brief }).success).toBe(true)
  })

  it('accepts an error envelope', () => {
    const code = ipcErrorCodeSchema.options[0]
    expect(
      briefIpcResultSchema.safeParse({ ok: false, error: { code, message: 'nope' } }).success,
    ).toBe(true)
  })

  it('rejects a successful envelope whose data is not a brief', () => {
    expect(briefIpcResultSchema.safeParse({ ok: true, data: { generatedAt: 1 } }).success).toBe(
      false,
    )
    expect(
      briefIpcResultSchema.safeParse({
        ok: true,
        data: { ...brief, workbook: { ...okWorkbook, highlights: Array(4).fill(highlight) } },
      }).success,
    ).toBe(false)
  })
})
