// #219: starter questions come only from what is really on the desk, and one
// click sends the question through the shared conversation store.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Commitment } from '../../shared/commitment'
import type { WorkItem, WorkView } from '../../shared/work-view'
import { AskDrawer } from './ask-drawer'
import { deriveStarterQuestions, MAX_STARTERS, nudgeIntoView } from './ask-starters'
import { AskView, createConversationStore } from './ask-view'
import { resetFaceStore } from './face/store'

const startAsk = vi.fn<(request: { requestId: string; question: string }) => Promise<unknown>>()
const cancelAsk = vi.fn<(request: { requestId: string }) => Promise<unknown>>()
const onAskEvent = vi.fn(() => () => {})
const getWorkView = vi.fn<() => Promise<unknown>>()
const listCommitments = vi.fn<() => Promise<unknown>>()

beforeEach(() => {
  startAsk.mockReset().mockImplementation(() => new Promise(() => {}))
  cancelAsk.mockReset().mockResolvedValue({ ok: true, data: {} })
  onAskEvent.mockReset().mockReturnValue(() => {})
  getWorkView.mockReset().mockResolvedValue({ ok: true, data: emptyView })
  listCommitments.mockReset().mockResolvedValue({ ok: true, data: [] })
  resetFaceStore()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { startAsk, cancelAsk, onAskEvent, getWorkView, listCommitments },
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const item = (overrides: Partial<WorkItem> = {}): WorkItem => ({
  key: 'workbook:changed:inv-1',
  source: 'workbook',
  title: 'inv-1 · Invoice one',
  detail: 'Changed · $10.00 → $11.00',
  at: 1,
  endsAt: null,
  allDay: false,
  ...overrides,
})
const mail = (overrides: Partial<WorkItem> = {}): WorkItem =>
  item({
    key: 'mail:mail-1',
    source: 'mail',
    title: 'A request',
    detail: 'Please review this',
    ...overrides,
  })
const view = (overrides: Partial<WorkView> = {}): WorkView => ({
  generatedAt: 1,
  note: '',
  sources: [
    { id: 'workbook', status: 'ready', count: 1, note: '' },
    { id: 'calendar', status: 'quiet', count: 0, note: '' },
    { id: 'mail', status: 'ready', count: 1, note: '' },
  ],
  items: [item(), mail()],
  ...overrides,
})
const emptyView = view({ items: [] })
const commitment = (overrides: Partial<Commitment> = {}): Commitment => ({
  id: '11111111-1111-4111-8111-111111111111',
  text: 'Send the report',
  status: 'active',
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
})

const flush = (): Promise<void> => act(async () => {})

const rect = (top: number, bottom: number, left = 0, right = 100): DOMRect =>
  ({
    top,
    bottom,
    left,
    right,
    width: right - left,
    height: bottom - top,
    x: left,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect

/** Replace scrollIntoView for one test, restoring whatever was there before it. */
const stubScrollIntoView = (): {
  scrollIntoView: ReturnType<typeof vi.fn>
  restore: () => void
} => {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>
  const previous = proto.scrollIntoView
  const scrollIntoView = vi.fn()
  proto.scrollIntoView = scrollIntoView
  return {
    scrollIntoView,
    restore: () => {
      proto.scrollIntoView = previous
    },
  }
}

describe('deriveStarterQuestions', () => {
  it('takes one starter from each real source, in plain language', () => {
    expect(deriveStarterQuestions(view(), [commitment()])).toEqual([
      {
        id: 'workbook:changed:inv-1',
        source: 'workbook',
        question: 'What changed with "Invoice one"?',
      },
      {
        id: 'mail:mail-1',
        source: 'inbox',
        question: '"A request" - what should I do about it?',
      },
      {
        id: 'commitment:11111111-1111-4111-8111-111111111111',
        source: 'commitment',
        question: '"Send the report" - what\'s next?',
      },
    ])
  })

  it('caps at three and shares the slots, so one busy source cannot crowd out the rest', () => {
    const rich = view({
      items: [
        item(),
        item({ key: 'workbook:changed:b', title: 'inv-b · Beta' }),
        item({ key: 'workbook:changed:c', title: 'inv-c · Gamma' }),
        mail(),
        mail({ key: 'mail:mail-2', title: 'Second request' }),
      ],
    })
    const starters = deriveStarterQuestions(rich, [
      commitment(),
      commitment({ id: '22222222-2222-4222-8222-222222222222', text: 'Book the room' }),
    ])
    expect(starters).toHaveLength(MAX_STARTERS)
    expect(starters.map((starter) => starter.source)).toEqual(['workbook', 'inbox', 'commitment'])
  })

  it('words added and removed workbook items honestly', () => {
    const starters = deriveStarterQuestions(
      view({
        items: [
          item({ key: 'workbook:added:n', title: 'n · New row', detail: 'Added · $1.00' }),
          item({ key: 'workbook:removed:g', title: 'g · Gone row', detail: 'Removed · $1.00' }),
        ],
      }),
      [],
    )
    expect(starters.map((starter) => starter.question)).toEqual([
      'What\'s new with "New row"?',
      'What happened to "Gone row"?',
    ])
  })

  it('shows nothing when the desk has nothing, rather than a generic suggestion', () => {
    expect(deriveStarterQuestions(emptyView, [])).toEqual([])
    expect(deriveStarterQuestions(null, [])).toEqual([])
    expect(
      deriveStarterQuestions(emptyView, [
        commitment({ status: 'done' }),
        commitment({ id: '22222222-2222-4222-8222-222222222222', status: 'dismissed' }),
      ]),
    ).toEqual([])
  })

  it('skips blank titles instead of rendering empty quotes', () => {
    expect(deriveStarterQuestions(view({ items: [item({ title: '   ' })] }), [])).toEqual([])
  })

  it('offers a commitment even when the combined view is empty', () => {
    expect(deriveStarterQuestions(emptyView, [commitment()])).toEqual([
      {
        id: 'commitment:11111111-1111-4111-8111-111111111111',
        source: 'commitment',
        question: '"Send the report" - what\'s next?',
      },
    ])
  })

  it('keeps the whole item text in the question, so nothing is unreachable', () => {
    const longTitle = 'August invoice 4,200.00 USD is unpaid and the vendor is asking again'
    const [starter] = deriveStarterQuestions(view({ items: [mail({ title: longTitle })] }), [])
    expect(starter?.question).toBe(`"${longTitle}" - what should I do about it?`)
  })
})

describe('nudgeIntoView', () => {
  const setUp = (
    viewRect: DOMRect,
    listRect: DOMRect,
  ): { view: HTMLDivElement; list: HTMLUListElement } => {
    const view = document.createElement('div')
    view.style.overflowY = 'auto'
    const list = document.createElement('ul')
    view.append(list)
    document.body.append(view)
    Object.defineProperties(view, {
      clientHeight: { configurable: true, value: viewRect.height },
      clientWidth: { configurable: true, value: viewRect.width },
      clientTop: { configurable: true, value: 0 },
      clientLeft: { configurable: true, value: 0 },
      scrollTop: { configurable: true, writable: true, value: 0 },
      scrollLeft: { configurable: true, writable: true, value: 0 },
    })
    vi.spyOn(view, 'getBoundingClientRect').mockReturnValue(viewRect)
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(listRect)
    return { view, list }
  }

  afterEach(() => {
    document.body.replaceChildren()
  })

  it('scrolls the container by the smallest delta that shows the whole list', () => {
    const { view, list } = setUp(rect(0, 300), rect(400, 450))
    nudgeIntoView(list)
    expect(view.scrollTop).toBe(150)
    expect(view.scrollLeft).toBe(0)
  })

  it('scrolls back to the top edge when the list is above the fold', () => {
    const { view, list } = setUp(rect(200, 500), rect(100, 150))
    nudgeIntoView(list)
    expect(view.scrollTop).toBe(-100)
  })

  it('leaves an already visible list alone', () => {
    const { view, list } = setUp(rect(0, 300), rect(50, 120))
    nudgeIntoView(list)
    expect(view.scrollTop).toBe(0)
    expect(view.scrollLeft).toBe(0)
  })

  it('never calls scrollIntoView', () => {
    const stub = stubScrollIntoView()
    try {
      const { list } = setUp(rect(0, 300), rect(400, 450))
      nudgeIntoView(list)
      expect(stub.scrollIntoView).not.toHaveBeenCalled()
    } finally {
      stub.restore()
    }
  })
})

describe('starter questions in Ask', () => {
  it('offers them, and one click sends the question through the shared store', async () => {
    getWorkView.mockResolvedValue({ ok: true, data: view() })
    const store = createConversationStore()
    render(<AskView store={store} />)

    const list = await screen.findByRole('list', { name: 'Starter questions' })
    const starter = screen.getByRole('button', { name: 'What changed with "Invoice one"?' })
    expect(list).toBeVisible()
    expect(starter).toHaveAttribute('data-starter-source', 'workbook')
    expect(starter.querySelector('span')).toHaveAttribute(
      'title',
      'What changed with "Invoice one"?',
    )
    fireEvent.click(starter)

    expect(startAsk).toHaveBeenCalledTimes(1)
    expect(startAsk.mock.calls[0]?.[0].question).toBe('What changed with "Invoice one"?')
    expect(screen.queryByRole('list', { name: 'Starter questions' })).toBeNull()
    expect(screen.getByText('What changed with "Invoice one"?')).toBeVisible()
    expect(screen.getByRole('textbox', { name: /ask/i })).toHaveFocus()
  })

  it('a double click sends only one question', async () => {
    getWorkView.mockResolvedValue({ ok: true, data: view() })
    render(<AskView />)
    const starter = await screen.findByRole('button', {
      name: 'What changed with "Invoice one"?',
    })
    fireEvent.click(starter)
    fireEvent.click(starter)
    expect(startAsk).toHaveBeenCalledTimes(1)
  })

  it('shows nothing when there is nothing on the desk', async () => {
    render(<AskView />)
    await flush()
    expect(screen.queryByRole('list', { name: 'Starter questions' })).toBeNull()
  })

  it('treats a failed read as no data, never as invented starters', async () => {
    getWorkView.mockResolvedValue({ ok: false, error: { code: 'INTERNAL', message: 'no' } })
    listCommitments.mockRejectedValue(new Error('bridge down'))
    render(<AskView />)
    await flush()
    expect(screen.queryByRole('list', { name: 'Starter questions' })).toBeNull()
  })

  it('survives the desk view rejecting outright', async () => {
    getWorkView.mockRejectedValue(new Error('no bridge'))
    render(<AskView />)
    await flush()
    expect(screen.queryByRole('list', { name: 'Starter questions' })).toBeNull()
  })

  it('waits for the opening brief to settle, so its snapshot cannot race this read', async () => {
    const brief = document.createElement('section')
    brief.setAttribute('data-brief-state', 'loading')
    document.body.append(brief)
    getWorkView.mockResolvedValue({ ok: true, data: view() })
    try {
      render(<AskView />)
      await flush()
      expect(getWorkView).not.toHaveBeenCalled()

      brief.setAttribute('data-brief-state', 'ok-changes-covered')
      await flush()
      expect(getWorkView).toHaveBeenCalled()
      expect(await screen.findByRole('button', { name: /Invoice one/ })).toBeVisible()
    } finally {
      brief.remove()
    }
  })

  it('hides them as soon as the user starts typing', async () => {
    getWorkView.mockResolvedValue({ ok: true, data: view() })
    render(<AskView />)
    await screen.findByRole('list', { name: 'Starter questions' })
    fireEvent.change(screen.getByRole('textbox', { name: /ask/i }), {
      target: { value: 'my own question' },
    })
    expect(screen.queryByRole('list', { name: 'Starter questions' })).toBeNull()
  })

  it.each([false, true])(
    'only nudges the starter list on the explicit Ask surface (drawer: %s)',
    async (drawer) => {
      getWorkView.mockResolvedValue({ ok: true, data: view() })
      const stub = stubScrollIntoView()
      // A real scroll container around Ask, so the test reads the scroll it causes.
      const scroller = document.createElement('div')
      scroller.style.overflowY = 'auto'
      Object.defineProperties(scroller, {
        clientHeight: { configurable: true, value: 300 },
        clientWidth: { configurable: true, value: 500 },
        clientTop: { configurable: true, value: 0 },
        clientLeft: { configurable: true, value: 0 },
        scrollTop: { configurable: true, writable: true, value: 0 },
        scrollLeft: { configurable: true, writable: true, value: 0 },
      })
      vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(rect(0, 300, 0, 500))
      document.body.append(scroller)
      let listRect = rect(400, 450)
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => listRect)
      try {
        render(<AskView faceScope={drawer ? 'modal' : undefined} />, { container: scroller })
        await screen.findByRole('list', { name: 'Starter questions' })
        // Only the overflow below the fold is scrolled, not the whole list to the top.
        expect(scroller.scrollTop).toBe(drawer ? 150 : 0)

        // A resize after mount must nudge again; the mount-only nudge missed that path.
        listRect = rect(500, 550)
        act(() => {
          window.dispatchEvent(new Event('resize'))
        })
        expect(scroller.scrollTop).toBe(drawer ? 400 : 0)
        expect(stub.scrollIntoView).not.toHaveBeenCalled()
      } finally {
        stub.restore()
        scroller.remove()
      }
    },
  )

  it('the shortcut drawer sees the same conversation the Desk Ask started', async () => {
    getWorkView.mockResolvedValue({ ok: true, data: view() })
    const store = createConversationStore()
    const desk = render(<AskView store={store} />)
    fireEvent.click(await screen.findByRole('button', { name: 'What changed with "Invoice one"?' }))
    desk.unmount()

    render(<AskDrawer store={store} focusSignal={0} onClose={() => {}} onOpenSettings={() => {}} />)
    expect(screen.getByText('What changed with "Invoice one"?')).toBeVisible()
  })
})
