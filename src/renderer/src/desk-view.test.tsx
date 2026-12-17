import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Brief } from '../../shared/brief'
import type { BriefIpcResult } from '../../shared/ipc-contract'
import { DeskView } from './desk-view'
import { notifyInboxChanged } from './inbox-refresh'

const HEADER = 'id,text,amount_cents,updated_at'
const BASELINE_AT = new Date('2026-03-03T08:00:00.000Z').getTime()
const GENERATED_AT = new Date('2026-03-04T09:30:00.000Z').getTime()

/** Locale-dependent, so computed with the very call the spec pins. */
const timestamp = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'short',
  timeStyle: 'short',
}).format(BASELINE_AT)

/** Collapses every whitespace run (including NBSP and the narrow NBSP ICU emits) to one space. */
const normalize = (text: string | null): string => (text ?? '').replace(/\s+/g, ' ').trim()

const inbox: Brief['inbox'] = {
  unreadCount: 7,
  items: [
    {
      id: 'i1',
      title: 'Quarterly invoice overdue',
      source: 'billing@acme.test',
      receivedAt: GENERATED_AT - 60_000,
    },
    { id: 'i2', title: 'Lunch with Priya', source: 'calendar', receivedAt: GENERATED_AT - 120_000 },
  ],
}

const counts = { added: 2, changed: 1, removed: 3 }

type Highlights = Extract<Brief['workbook'], { status: 'ok' }>['highlights']

const highlights: Highlights = [
  {
    kind: 'changed',
    id: 'inv-002',
    text: 'Standing desk order',
    amountCents: '125000',
    deltaCents: '150',
  },
  {
    kind: 'added',
    id: 'inv-006',
    text: 'Whiteboard markers',
    amountCents: '1250',
    deltaCents: null,
  },
  {
    kind: 'removed',
    id: 'inv-003',
    text: 'Partial refund',
    amountCents: '-4550',
    deltaCents: null,
  },
]

const briefWith = (workbook: Brief['workbook'], inboxSection: Brief['inbox'] = inbox): Brief => ({
  generatedAt: GENERATED_AT,
  workbook,
  inbox: inboxSection,
})

const okBrief = (
  overrides: { windowCovered: boolean; counts?: typeof counts; highlights?: Highlights },
  inboxSection: Brief['inbox'] = inbox,
): Brief =>
  briefWith(
    {
      status: 'ok',
      baselineCapturedAt: BASELINE_AT,
      windowCovered: overrides.windowCovered,
      counts: overrides.counts ?? counts,
      highlights: overrides.highlights ?? highlights,
    },
    inboxSection,
  )

const emptyCounts = { added: 0, changed: 0, removed: 0 }
const EXPECTED_PATH = '/home/someone/Nexuus/data/workbook.csv'
const failedNarrative: NonNullable<Brief['narrative']> = {
  status: 'error',
  message: 'The AI provider had a problem on its side.',
  call: { id: 'call-1', purpose: 'brief' },
  manifest: [],
  retryable: true,
}

const BRIEFS = {
  'first-look-missing': briefWith({
    status: 'missing',
    reason: 'file_missing',
    expectedPath: EXPECTED_PATH,
  }),
  'missing-baseline': briefWith({
    status: 'missing',
    reason: 'file_missing',
    expectedPath: EXPECTED_PATH,
    hadBaseline: true,
  }),
  invalid: briefWith({ status: 'invalid', expectedPath: EXPECTED_PATH }),
  'no-baseline': briefWith({ status: 'no-baseline' }),
  'ok-empty-covered': okBrief({ windowCovered: true, counts: emptyCounts, highlights: [] }),
  'ok-empty-uncovered': okBrief({ windowCovered: false, counts: emptyCounts, highlights: [] }),
  'ok-changes-covered': okBrief({ windowCovered: true }),
  'ok-changes-uncovered': okBrief({ windowCovered: false }),
} satisfies Record<string, Brief>

const BRIEF_STATES = Object.entries(BRIEFS) as Array<[keyof typeof BRIEFS, Brief]>

const getBrief = vi.fn<() => Promise<BriefIpcResult>>()
const setDataSource = vi.fn()
const pickDataSource = vi.fn()
const clearSampleDesk = vi.fn()

const ok = (brief: Brief): BriefIpcResult => ({ ok: true, data: brief })

interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}

const defer = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  getBrief.mockReset()
  setDataSource.mockReset()
  pickDataSource.mockReset()
  clearSampleDesk.mockReset()
  clearSampleDesk.mockResolvedValue({ ok: true, data: { cleared: true } })
  getBrief.mockResolvedValue(ok(briefWith({ status: 'no-baseline' })))
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getBrief, setDataSource, pickDataSource, clearSampleDesk },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** The single element carrying the state: the root of the view. */
const stateRoot = (container: HTMLElement): HTMLElement => {
  const roots = container.querySelectorAll<HTMLElement>('[data-brief-state]')
  expect(roots).toHaveLength(1)
  return roots[0] as HTMLElement
}

const waitForState = async (container: HTMLElement, state: string): Promise<HTMLElement> => {
  await waitFor(() => expect(stateRoot(container)).toHaveAttribute('data-brief-state', state))
  return stateRoot(container)
}

const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'BR',
  'BUTTON',
  'DD',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'TABLE',
  'TBODY',
  'TD',
  'TFOOT',
  'TH',
  'THEAD',
  'TR',
  'UL',
])

/**
 * Visible text, the way a reader sees it: block-level elements start a new line,
 * inline elements and adjacent text nodes stay glued. jsdom has no `innerText`,
 * and plain `textContent` would fuse "0.05" and "7 unread" across two blocks.
 */
const flatten = (node: Node): string => {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent ?? ''
  }
  const inner = Array.from(node.childNodes, flatten).join('')
  return node instanceof HTMLElement && BLOCK_TAGS.has(node.tagName) ? ` ${inner} ` : inner
}

const textOf = (element: HTMLElement): string => normalize(flatten(element))

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * True when `formatted` appears as a whole money token: not glued to a longer
 * number or sign on the left, not continued by more digits on the right.
 */
const showsMoney = (text: string, formatted: string): boolean =>
  new RegExp(`(^|[^-+\\d.,])${escapeRegExp(formatted)}(?!\\d)`).test(text)

const showsSignedMoney = (text: string, formatted: string): boolean =>
  new RegExp(`(^|[^\\d.,])${escapeRegExp(formatted)}(?!\\d)`).test(text)

const renderBrief = async (
  brief: Brief,
  state: string,
): Promise<{ container: HTMLElement; root: HTMLElement; text: string }> => {
  getBrief.mockResolvedValue(ok(brief))
  const { container } = render(<DeskView />)
  const root = await waitForState(container, state)
  return { container, root, text: textOf(root) }
}

describe('DeskView data-brief-state', () => {
  it('shows loading with role="status" while the request is in flight', async () => {
    const pending = defer<BriefIpcResult>()
    getBrief.mockReturnValue(pending.promise)

    const { container } = render(<DeskView />)

    expect(stateRoot(container)).toHaveAttribute('data-brief-state', 'loading')
    // spec-37: the status region is always mounted; loading is asserted on its content.
    expect(screen.getByRole('status')).toHaveTextContent('Loading opening brief…')

    await act(async () => {
      pending.resolve(ok(briefWith({ status: 'no-baseline' })))
    })
    await waitForState(container, 'no-baseline')
    // spec-37: the persistent status region no longer unmounts; it no longer says loading.
    expect(screen.getByRole('status')).not.toHaveTextContent('Loading opening brief…')
  })

  it.each(BRIEF_STATES)(
    'renders %s as the root <section aria-label="Opening brief">',
    async (state, brief) => {
      const { container, root } = await renderBrief(brief, state)

      const region = screen.getByRole('region', { name: 'Opening brief' })
      expect(region).toBe(root)
      expect(root.tagName).toBe('SECTION')
      expect(container.querySelectorAll('[data-brief-state]')).toHaveLength(1)
      expect(getBrief).toHaveBeenCalledTimes(1)
      expect(getBrief.mock.calls[0]).toEqual([])
    },
  )

  it('shows the error state with data-error-code and a Retry button for an envelope error', async () => {
    getBrief.mockResolvedValue({
      ok: false,
      error: {
        code: 'UNTRUSTED_SENDER',
        message: 'The request did not come from the app renderer.',
      },
    })

    const { container } = render(<DeskView />)
    const root = await waitForState(container, 'error')

    expect(root).toHaveAttribute('data-error-code', 'UNTRUSTED_SENDER')
    expect(within(root).getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })

  it('reaches the error state with a Retry button when the bridge rejects', async () => {
    getBrief.mockRejectedValue(new Error('ipc unavailable in this test'))

    const { container } = render(<DeskView />)
    const root = await waitForState(container, 'error')

    expect(root).toHaveAttribute('data-error-code', 'INTERNAL')
    expect(within(root).getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(root).toHaveTextContent("I couldn't read your desk just now.")
    expect(textOf(root)).not.toContain('ipc unavailable in this test')
  })

  it('adds no level-1 heading: the app header owns the single h1', async () => {
    const { container } = await renderBrief(
      okBrief({ windowCovered: false }),
      'ok-changes-uncovered',
    )

    expect(container.querySelector('h1')).toBeNull()
  })
})

describe('DeskView pinned copy', () => {
  it('first-look-missing says plainly that no workbook is there yet', async () => {
    const { text } = await renderBrief(BRIEFS['first-look-missing'], 'first-look-missing')

    expect(text).toContain('workbook not found yet')
    expect(text).not.toContain(EXPECTED_PATH)
    expect(text).not.toContain(HEADER)
  })

  it.each(['no_data_source', 'file_missing'] as const)(
    'first-look-missing (%s) offers a way to choose a data source',
    async (reason) => {
      const { root, text } = await renderBrief(
        briefWith({ status: 'missing', reason, expectedPath: EXPECTED_PATH }),
        'first-look-missing',
      )

      expect(text).not.toContain(EXPECTED_PATH)
      expect(text).not.toContain(HEADER)
      expect(within(root).getByRole('button', { name: 'Choose folder' })).toBeInTheDocument()
      expect(within(root).getByRole('button', { name: 'Use the sample desk' })).toBeInTheDocument()
    },
  )

  it('missing-baseline keeps the story that the desk read it before, without first-look recovery', async () => {
    const { root, text } = await renderBrief(BRIEFS['missing-baseline'], 'missing-baseline')

    expect(text).toContain('I had read your workbook before')
    expect(text).not.toContain('No workbook is set up yet')
    expect(within(root).getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(within(root).queryByRole('button', { name: 'Choose folder' })).toBeNull()
  })

  it('invalid says the workbook could not be read, without the CSV header', async () => {
    const narrative = {
      status: 'error' as const,
      message: 'No AI endpoint is saved.',
      call: null,
      manifest: [],
      retryable: true,
    }
    const { text } = await renderBrief({ ...BRIEFS.invalid, narrative }, 'invalid')

    expect(text).toContain('could not be read')
    expect(text).not.toContain(HEADER)
    // The workbook problem leads, not the failed narrative.
    expect(text).toContain("I found your workbook, but I couldn't read it")
    expect(text).not.toContain("couldn't finish writing this up")
  })

  it('leads with the desk state, never the failed narrative', async () => {
    for (const [brief, state, lead] of [
      [BRIEFS['first-look-missing'], 'first-look-missing', 'First look: workbook not found yet.'],
      [BRIEFS['no-baseline'], 'no-baseline', 'First look: I read your workbook at'],
      [BRIEFS['ok-empty-covered'], 'ok-empty-covered', 'I found 7 things waiting in your inbox.'],
      [BRIEFS['ok-changes-covered'], 'ok-changes-covered', 'Here is what moved'],
    ] as const) {
      const { root } = await renderBrief({ ...brief, narrative: failedNarrative }, state)
      expect(root.querySelector('[data-brief-voice="lead"]')).toHaveTextContent(lead)
    }
  })

  it('acknowledges a retry with the new read time, not an old one', async () => {
    const at = (value: number): string =>
      new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' }).format(value)
    const first = { ...BRIEFS['first-look-missing'], generatedAt: GENERATED_AT }
    const second = { ...BRIEFS['first-look-missing'], generatedAt: GENERATED_AT + 3_600_000 }
    getBrief.mockResolvedValueOnce(ok(first)).mockResolvedValueOnce(ok(second))

    const { container } = render(<DeskView />)
    await waitForState(container, 'first-look-missing')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() =>
      expect(textOf(stateRoot(container))).toContain(
        normalize(`I looked again at ${at(second.generatedAt)}`),
      ),
    )
    expect(textOf(stateRoot(container))).not.toContain(at(first.generatedAt))
    // The acknowledgement reaches the live region too, not only the eye.
    expect(screen.getByRole('status')).toHaveTextContent(
      `I looked again at ${at(second.generatedAt)}`,
    )
  })

  it('does not acknowledge a retry that failed once the inbox reloads', async () => {
    getBrief
      .mockResolvedValueOnce(ok(BRIEFS['first-look-missing']))
      .mockResolvedValueOnce({ ok: false, error: { code: 'INTERNAL', message: 'x' } })
      .mockResolvedValueOnce(
        ok({ ...BRIEFS['first-look-missing'], generatedAt: GENERATED_AT + 3_600_000 }),
      )

    const { container } = render(<DeskView />)
    await waitForState(container, 'first-look-missing')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitForState(container, 'error')

    act(() => notifyInboxChanged())
    await waitForState(container, 'first-look-missing')

    expect(textOf(stateRoot(container))).not.toContain('I looked again')
    expect(screen.getByRole('status')).not.toHaveTextContent('I looked again')
  })

  it('does not call the desk quiet while the inbox has items', async () => {
    const { root } = await renderBrief(
      okBrief({ windowCovered: true, counts: emptyCounts, highlights: [] }),
      'ok-empty-covered',
    )

    const lead = root.querySelector('[data-brief-voice="lead"]')
    expect(lead).toHaveTextContent('I found 7 things waiting in your inbox.')
    expect(lead).not.toHaveTextContent('Your desk is quiet.')
  })

  it('no-baseline says First look', async () => {
    const { text } = await renderBrief(BRIEFS['no-baseline'], 'no-baseline')

    expect(text).toContain('First look')
  })

  it('ok-empty-covered says nothing changed in the last 24 hours', async () => {
    const { text } = await renderBrief(BRIEFS['ok-empty-covered'], 'ok-empty-covered')

    expect(text).toContain('Nothing changed in the last 24 hours')
    expect(text).not.toContain('Nothing changed since')
  })

  it('ok-empty-uncovered names the baseline time and never claims 24 hours were covered', async () => {
    const { text } = await renderBrief(BRIEFS['ok-empty-uncovered'], 'ok-empty-uncovered')

    expect(text).toContain(normalize(`Nothing changed since ${timestamp}`))
    expect(text).not.toMatch(/in the last 24 hours/i)
  })

  it('ok-changes-covered leads with the 24 hour window, then the three counts in order', async () => {
    const { text } = await renderBrief(BRIEFS['ok-changes-covered'], 'ok-changes-covered')

    const window = text.indexOf('In the last 24 hours')
    const added = text.indexOf('2 added')
    const changed = text.indexOf('1 changed')
    const removed = text.indexOf('3 removed')
    expect(window).toBeGreaterThanOrEqual(0)
    expect(added).toBeGreaterThan(window)
    expect(changed).toBeGreaterThan(added)
    expect(removed).toBeGreaterThan(changed)
    expect(text).not.toMatch(/less than 24 hours/i)
  })

  it('ok-changes-uncovered leads with Since {timestamp} (no 24h claim), then the counts', async () => {
    const { text } = await renderBrief(BRIEFS['ok-changes-uncovered'], 'ok-changes-uncovered')

    // The fixture baseline sits 25.5 hours before the brief was generated:
    // beyond the one-hour tolerance, so neither "last 24 hours" nor
    // "less than 24 hours" may be claimed for it.
    const since = text.indexOf(normalize(`Since ${timestamp}`))
    const added = text.indexOf('2 added')
    const changed = text.indexOf('1 changed')
    const removed = text.indexOf('3 removed')
    expect(since).toBeGreaterThanOrEqual(0)
    expect(text).not.toMatch(/less than 24 hours/i)
    expect(added).toBeGreaterThan(since)
    expect(changed).toBeGreaterThan(added)
    expect(removed).toBeGreaterThan(changed)
    expect(text).not.toMatch(/in the last 24 hours/i)
  })

  it('uses the full change count, not the number of highlights', async () => {
    const { text } = await renderBrief(
      okBrief({ windowCovered: true, counts: { added: 12, changed: 40, removed: 5 } }),
      'ok-changes-covered',
    )

    expect(text).toContain('12 added')
    expect(text).toContain('40 changed')
    expect(text).toContain('5 removed')
  })
})

describe('DeskView inbox section', () => {
  it.each(BRIEF_STATES)('%s shows the unread count and every inbox item', async (state, brief) => {
    const { text } = await renderBrief(brief, state)

    expect(text).toContain('7 unread')
    expect(text).toContain('Quarterly invoice overdue')
    expect(text).toContain('billing@acme.test')
    expect(text).toContain('Lunch with Priya')
    expect(text).toContain('calendar')
  })

  it('shows 0 unread for an empty inbox', async () => {
    const { text } = await renderBrief(
      briefWith({ status: 'no-baseline' }, { unreadCount: 0, items: [] }),
      'no-baseline',
    )

    expect(text).toContain('0 unread')
  })

  it('shows an unread count larger than the items it lists', async () => {
    const { text } = await renderBrief(
      briefWith({ status: 'no-baseline' }, { unreadCount: 12, items: inbox.items.slice(0, 1) }),
      'no-baseline',
    )

    expect(text).toContain('12 unread')
    expect(text).toContain('Quarterly invoice overdue')
    expect(text).not.toContain('Lunch with Priya')
  })

  it('keeps the inbox when the workbook could not be read', async () => {
    const { text } = await renderBrief(BRIEFS.invalid, 'invalid')

    expect(text).toContain('7 unread')
    expect(text).toContain('Quarterly invoice overdue')
  })
})

describe('DeskView highlights', () => {
  it('renders the highlights in the order received', async () => {
    // Deliberately not sorted by kind or magnitude: the composer already ranked them.
    const received = [
      { kind: 'added', id: 'z', text: 'Zulu payment', amountCents: '5', deltaCents: null },
      {
        kind: 'removed',
        id: 'y',
        text: 'Yankee refund',
        amountCents: '-9999999',
        deltaCents: null,
      },
      { kind: 'changed', id: 'x', text: 'Xray invoice', amountCents: '300', deltaCents: '100' },
    ] as Highlights

    const { text } = await renderBrief(
      okBrief({ windowCovered: false, highlights: received }),
      'ok-changes-uncovered',
    )

    const order = ['Zulu payment', 'Yankee refund', 'Xray invoice'].map((label) =>
      text.indexOf(label),
    )
    expect(order.every((index) => index >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('shows each highlight with its text, amount and the signed delta of a changed row', async () => {
    const { text } = await renderBrief(okBrief({ windowCovered: true }), 'ok-changes-covered')

    expect(text).toContain('Standing desk order')
    expect(showsMoney(text, '1,250.00')).toBe(true)
    expect(text).toContain('Whiteboard markers')
    expect(showsMoney(text, '12.50')).toBe(true)
    expect(text).toContain('Partial refund')
    expect(showsMoney(text, '-45.50')).toBe(true)
    expect(showsSignedMoney(text, '+1.50')).toBe(true)
  })
})

describe('DeskView money', () => {
  const addedWith = (amountCents: string): Highlights => [
    { kind: 'added', id: 'money', text: 'Money row', amountCents, deltaCents: null },
  ]

  it.each([
    ['-12345678901234567890', '-123,456,789,012,345,678.90'],
    ['9007199254740993', '90,071,992,547,409.93'],
    ['12345678901234567891', '123,456,789,012,345,678.91'],
    ['5', '0.05'],
    ['-5', '-0.05'],
    ['100', '1.00'],
    ['0', '0.00'],
    ['1', '0.01'],
    ['99', '0.99'],
    ['-100', '-1.00'],
    ['100000', '1,000.00'],
    ['99999999', '999,999.99'],
    ['100000000', '1,000,000.00'],
    ['1234567', '12,345.67'],
  ])('renders the amount %s as %s', async (amountCents, formatted) => {
    const { text } = await renderBrief(
      okBrief({
        windowCovered: false,
        counts: { added: 1, changed: 0, removed: 0 },
        highlights: addedWith(amountCents),
      }),
      'ok-changes-uncovered',
    )

    expect(showsMoney(text, formatted)).toBe(true)
  })

  it.each([
    ['150', '+1.50'],
    ['-25', '-0.25'],
    ['5', '+0.05'],
    ['12345678901234567890', '+123,456,789,012,345,678.90'],
    ['-12345678901234567890', '-123,456,789,012,345,678.90'],
  ])('renders the delta %s of a changed row as %s', async (deltaCents, formatted) => {
    const { text } = await renderBrief(
      okBrief({
        windowCovered: false,
        counts: { added: 0, changed: 1, removed: 0 },
        highlights: [
          { kind: 'changed', id: 'c', text: 'Delta row', amountCents: '777', deltaCents },
        ],
      }),
      'ok-changes-uncovered',
    )

    expect(showsSignedMoney(text, formatted)).toBe(true)
  })

  it('never shows a positive amount with a plus sign or a currency symbol', async () => {
    const { text } = await renderBrief(
      okBrief({
        windowCovered: false,
        counts: { added: 1, changed: 0, removed: 0 },
        highlights: addedWith('125000'),
      }),
      'ok-changes-uncovered',
    )

    expect(text).toContain('1,250.00')
    expect(text).not.toContain('+1,250.00')
    expect(text).not.toMatch(/[$€£¥]/)
  })
})

describe('DeskView Retry', () => {
  it('re-invokes getBrief, shows loading while in flight, then the new state', async () => {
    getBrief.mockResolvedValueOnce({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })
    const second = defer<BriefIpcResult>()
    getBrief.mockReturnValueOnce(second.promise)

    const { container } = render(<DeskView />)
    const errorRoot = await waitForState(container, 'error')
    expect(getBrief).toHaveBeenCalledTimes(1)

    fireEvent.click(within(errorRoot).getByRole('button', { name: 'Retry' }))

    expect(getBrief).toHaveBeenCalledTimes(2)
    expect(stateRoot(container)).toHaveAttribute('data-brief-state', 'loading')
    expect(screen.getByRole('status')).toBeInTheDocument()

    await act(async () => {
      second.resolve(ok(briefWith({ status: 'no-baseline' })))
    })

    const root = await waitForState(container, 'no-baseline')
    expect(root).not.toHaveAttribute('data-error-code')
    expect(within(root).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    expect(getBrief).toHaveBeenCalledTimes(2)
  })

  it('can fail again and be retried again', async () => {
    getBrief.mockResolvedValue({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })

    const { container } = render(<DeskView />)
    const first = await waitForState(container, 'error')
    fireEvent.click(within(first).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(getBrief).toHaveBeenCalledTimes(2))
    const second = await waitForState(container, 'error')
    fireEvent.click(within(second).getByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(getBrief).toHaveBeenCalledTimes(3))
    await waitForState(container, 'error')
  })

  it('does not call getBrief again on its own after settling', async () => {
    const { container } = render(<DeskView />)
    await waitForState(container, 'no-baseline')

    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(getBrief).toHaveBeenCalledTimes(1)
  })
})

describe('DeskView lifecycle', () => {
  it('renders under StrictMode: settles, stays quiet and calls the bridge at most twice', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    getBrief.mockResolvedValue(ok(okBrief({ windowCovered: false })))

    const { container } = render(
      <StrictMode>
        <DeskView />
      </StrictMode>,
    )
    const root = await waitForState(container, 'ok-changes-uncovered')

    expect(container.querySelectorAll('[data-brief-state]')).toHaveLength(1)
    expect(textOf(root)).toContain('7 unread')
    expect(textOf(root)).toContain('Standing desk order')
    expect(getBrief.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(getBrief.mock.calls.length).toBeLessThanOrEqual(2)
    expect(errors).not.toHaveBeenCalled()
    expect(warnings).not.toHaveBeenCalled()
  })

  it('under StrictMode never sticks on loading when the first request is superseded', async () => {
    // The real backend answers differently once a snapshot exists: first no-baseline,
    // then ok/empty/uncovered. Whichever the view settles on, it must settle.
    getBrief
      .mockResolvedValueOnce(ok(briefWith({ status: 'no-baseline' })))
      .mockResolvedValue(ok(okBrief({ windowCovered: false, counts: emptyCounts, highlights: [] })))

    const { container } = render(
      <StrictMode>
        <DeskView />
      </StrictMode>,
    )

    await waitFor(() =>
      expect(['no-baseline', 'ok-empty-uncovered']).toContain(
        stateRoot(container).getAttribute('data-brief-state'),
      ),
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(['no-baseline', 'ok-empty-uncovered']).toContain(
      stateRoot(container).getAttribute('data-brief-state'),
    )
  })

  it('does not throw or warn when the response arrives after unmount', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const pending = defer<BriefIpcResult>()
    getBrief.mockReturnValue(pending.promise)

    const { unmount } = render(<DeskView />)
    unmount()
    await act(async () => {
      pending.resolve(ok(briefWith({ status: 'no-baseline' })))
    })

    expect(errors).not.toHaveBeenCalled()
  })
})

describe('DeskView sample labelling', () => {
  it('shows one banner and a Sample chip when the desk is the sample', async () => {
    const { text } = await renderBrief(
      { ...briefWith({ status: 'no-baseline' }), sample: true },
      'no-baseline',
    )

    expect(text).toContain('You are looking at sample data.')
    expect(screen.getByText('You are looking at sample data.')).not.toHaveFocus()
    expect(text).toContain('Sample')
  })

  it('shows neither label for a real desk', async () => {
    const { text } = await renderBrief(briefWith({ status: 'no-baseline' }), 'no-baseline')

    expect(text).not.toContain('You are looking at sample data.')
  })
})

describe('DeskView explicit sample focus', () => {
  it.each(['error', 'non-sample'] as const)(
    'does not use stale focus intent after a %s action-owned brief read',
    async (settlement) => {
      const activation = defer<{ ok: true; data: { active: true; path: string } }>()
      const explicitRead = defer<BriefIpcResult>()
      Object.assign(window.desk, { activateSampleDesk: vi.fn(() => activation.promise) })
      getBrief.mockResolvedValueOnce(ok(BRIEFS['first-look-missing']))
      getBrief.mockImplementationOnce(() => explicitRead.promise)
      getBrief.mockResolvedValue(ok({ ...briefWith({ status: 'no-baseline' }), sample: true }))
      render(<DeskView />)

      const sample = await screen.findByRole('button', { name: 'Use the sample desk' })
      sample.focus()
      fireEvent.click(sample)
      await act(async () =>
        activation.resolve({ ok: true, data: { active: true, path: '/sample' } }),
      )
      await waitFor(() => expect(getBrief).toHaveBeenCalledTimes(2))
      await act(async () => {
        explicitRead.resolve(
          settlement === 'error'
            ? { ok: false, error: { code: 'INTERNAL', message: 'Fixture brief was unavailable' } }
            : ok(briefWith({ status: 'no-baseline' })),
        )
      })
      expect(document.body).toHaveFocus()
      act(() => notifyInboxChanged())
      const status = await screen.findByText('You are looking at sample data.')
      expect(status).not.toHaveFocus()
      expect(document.body).toHaveFocus()
    },
  )

  it.each([false, true])('only hands off focus if the owner stayed (moved: %s)', async (moved) => {
    const activation = defer<{ ok: true; data: { active: true; path: string } }>()
    const activateSampleDesk = vi.fn(() => activation.promise)
    getBrief.mockResolvedValueOnce(ok(BRIEFS['first-look-missing']))
    getBrief.mockResolvedValue(ok({ ...briefWith({ status: 'no-baseline' }), sample: true }))
    Object.assign(window.desk, { activateSampleDesk })
    render(
      <>
        <button type="button">Other control</button>
        <DeskView />
      </>,
    )

    const sample = await screen.findByRole('button', { name: 'Use the sample desk' })
    const other = screen.getByRole('button', { name: 'Other control' })
    sample.focus()
    fireEvent.click(sample)
    if (moved) other.focus()
    await act(async () => activation.resolve({ ok: true, data: { active: true, path: '/sample' } }))
    const status = await screen.findByText('You are looking at sample data.')
    expect(moved ? other : status).toHaveFocus()
    expect(activateSampleDesk).toHaveBeenCalledOnce()
  })
})

describe('DeskView sample clearing', () => {
  it('names a refused Clear samples action instead of dropping it', async () => {
    clearSampleDesk.mockResolvedValue({
      ok: false,
      error: { code: 'INTERNAL', message: 'The sample rows could not be cleared.' },
    })
    getBrief.mockResolvedValue(ok({ ...briefWith({ status: 'no-baseline' }), sample: true }))
    render(<DeskView />)

    await screen.findByText('You are looking at sample data.')
    fireEvent.click(screen.getByRole('button', { name: 'Clear samples' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The sample rows could not be cleared.',
    )
  })

  it('reloads the brief after samples are cleared', async () => {
    getBrief.mockResolvedValue(ok({ ...briefWith({ status: 'no-baseline' }), sample: true }))
    render(<DeskView />)

    await screen.findByText('You are looking at sample data.')
    fireEvent.click(screen.getByRole('button', { name: 'Clear samples' }))

    await waitFor(() => expect(clearSampleDesk).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(getBrief).toHaveBeenCalledTimes(2))
  })
})

describe('DeskView daily digest', () => {
  const dayKeyOf = (date: Date): string =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  const hhmmOf = (ts: number): string => {
    const date = new Date(ts)
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  }
  const TEXT =
    'Desk digest for today. Pass: sources ok. Inbox: 1 waiting. Changes since the last digest: 1 (file).'

  const withDigest = (digest: Brief['digest']): Brief => ({
    ...briefWith({ status: 'no-baseline' }),
    digest,
  })

  it('renders the digest section with its stamp and the trail control navigates', async () => {
    const writtenAt = GENERATED_AT
    const today = dayKeyOf(new Date())
    getBrief.mockResolvedValue(ok(withDigest({ day: today, writtenAt, text: TEXT })))
    const onOpenActivity = vi.fn()
    render(<DeskView onOpenActivity={onOpenActivity} />)

    expect(await screen.findByText('Daily digest')).toBeTruthy()
    const snapshot = screen.getByRole('region', { name: 'Daily digest snapshot' })
    expect(snapshot).toHaveAccessibleDescription(/Saved snapshot .* Counts reflect that pass/)
    expect(within(snapshot).getByText(`${today} ${hhmmOf(writtenAt)}`)).toHaveAttribute(
      'datetime',
      new Date(writtenAt).toISOString(),
    )
    expect(within(snapshot).getByText(TEXT)).toBeVisible()
    expect(screen.getByText(/Latest brief/).parentElement).toHaveTextContent(
      `${inbox.unreadCount} unread`,
    )
    expect(within(snapshot).queryByText(/Latest brief/)).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Inbox' }).compareDocumentPosition(snapshot)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open the activity trail' }))
    expect(onOpenActivity).toHaveBeenCalledTimes(1)
  })

  it('shows no digest section when the brief has none', async () => {
    getBrief.mockResolvedValue(ok(briefWith({ status: 'no-baseline' })))
    render(<DeskView onOpenActivity={() => {}} />)

    await waitFor(() => expect(getBrief).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('Daily digest')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open the activity trail' })).toBeNull()
  })

  it('marks a digest from yesterday as stale', async () => {
    const nowDate = new Date()
    const yesterday = new Date(
      nowDate.getFullYear(),
      nowDate.getMonth(),
      nowDate.getDate() - 1,
      9,
      5,
    )
    getBrief.mockResolvedValue(
      ok(
        withDigest({
          day: dayKeyOf(yesterday),
          writtenAt: yesterday.getTime(),
          text: TEXT,
        }),
      ),
    )
    render(<DeskView onOpenActivity={() => {}} />)

    expect(
      await screen.findByText(`Yesterday's digest (${dayKeyOf(yesterday)} 09:05)`),
    ).toBeTruthy()
  })

  it('expands long digest text on demand', async () => {
    const longText = `Desk digest. ${'line '.repeat(60)}`
    getBrief.mockResolvedValue(
      ok(withDigest({ day: dayKeyOf(new Date()), writtenAt: GENERATED_AT, text: longText })),
    )
    render(<DeskView onOpenActivity={() => {}} />)

    expect(await screen.findByText('Daily digest')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy()
  })

  it('refetches the brief when a completed pass pushes loop:changed', async () => {
    let listener: (() => void) | null = null
    let unsubscribed = false
    Object.defineProperty(window, 'desk', {
      configurable: true,
      value: {
        getBrief,
        setDataSource,
        pickDataSource,
        clearSampleDesk,
        onLoopChanged: (fn: () => void) => {
          listener = fn
          return () => {
            unsubscribed = true
          }
        },
      },
    })
    getBrief.mockResolvedValue(ok(briefWith({ status: 'no-baseline' })))
    const { unmount } = render(<DeskView />)

    await waitFor(() => expect(getBrief).toHaveBeenCalledTimes(1))
    expect(listener).not.toBeNull()
    act(() => {
      listener?.()
    })
    await waitFor(() => expect(getBrief).toHaveBeenCalledTimes(2))

    unmount()
    expect(unsubscribed).toBe(true)
  })
})
