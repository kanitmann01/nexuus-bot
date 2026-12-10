// RED tests for #39, renderer (spec-39-interfaces.md "Renderer state and accessibility").
// ASSUMED: `AskView` is exported from ./ask-view and talks only to window.desk.{startAsk,cancelAsk,
// onAskEvent}; the answer DOM carries data-answer-state (+ data-error-code on failure); the ask input
// and each Cancel control are labelled. The view loads dynamically so a missing module fails each test.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DONE_DURATION_MS } from './face/moods'
import { getSnapshot, listFaceActivities, resetFaceStore } from './face/store'

type Ev = Record<string, unknown>
const c = (seq: number, text: string): Ev => ({ seq, type: 'chunk', text })
const end = (seq: number, reason: string, extra: Ev = {}): Ev => ({
  seq,
  type: 'end',
  reason,
  ...(reason === 'complete' ? { sources: [] } : {}),
  ...extra,
})
const err = (code: string, message: string) => ({ error: { code, message } })
const TRUNC = err('MODEL_INVALID_RESPONSE', 'The answer was truncated.')
const NET = err('MODEL_NETWORK', 'The AI provider did not answer: reset')

const listeners = new Set<(e: unknown) => void>()
const startAsk = vi.fn<(r: { requestId: string; question: string }) => Promise<unknown>>()
const cancelAsk = vi.fn<(r: { requestId: string }) => Promise<unknown>>()
const onAskEvent = vi.fn((cb: (e: unknown) => void) => {
  listeners.add(cb)
  return () => void listeners.delete(cb)
})
const invokes: { resolve(v: unknown): void; reject(e: unknown): void }[] = []

beforeEach(() => {
  vi.useFakeTimers()
  listeners.clear()
  invokes.length = 0
  startAsk.mockReset().mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        invokes.push({ resolve, reject })
      }),
  )
  cancelAsk.mockReset().mockImplementation(async (r) => ({
    ok: true,
    data: { requestId: r.requestId, cancelled: true },
  }))
  onAskEvent.mockClear()
  resetFaceStore()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { startAsk, cancelAsk, onAskEvent },
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const idOf = (n: number) => startAsk.mock.calls[n - 1]?.[0].requestId as string
const flush = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const emit = async (n: number, ev: Ev | ({ requestId: string } & Ev)) =>
  act(async () => {
    for (const l of [...listeners]) l({ requestId: idOf(n), ...ev })
  })

const mount = async (strict = false, onOpenSettings?: () => void) => {
  const path = './ask-view'
  const { AskView } = (await import(/* @vite-ignore */ path)) as {
    AskView: (props: { onOpenSettings?: (() => void) | undefined }) => React.JSX.Element
  }
  return render(
    strict ? (
      <StrictMode>
        <AskView onOpenSettings={onOpenSettings} />
      </StrictMode>
    ) : (
      <AskView onOpenSettings={onOpenSettings} />
    ),
  )
}
const ask = async (text: string) => {
  const input = screen.getByRole('textbox', { name: /ask/i }) as HTMLInputElement
  fireEvent.change(input, { target: { value: text } })
  await act(async () => void fireEvent.submit(input.closest('form') as HTMLFormElement))
}
const answers = () => [...document.querySelectorAll<HTMLElement>('[data-answer-state]')]
const state = (i = 0) => answers()[i]?.getAttribute('data-answer-state')
const errCode = (el?: HTMLElement) =>
  (el?.matches('[data-error-code]') ? el : el?.querySelector('[data-error-code]'))?.getAttribute(
    'data-error-code',
  )
const incomplete = (i = 0) => /incomplete/i.test(answers()[i]?.textContent ?? '')

describe('ask box: submission', () => {
  it('sends one typed start for a nonblank question and shows question then answer in order', async () => {
    await mount()
    await ask('   ')
    expect(startAsk).not.toHaveBeenCalled()
    expect(answers()).toHaveLength(0)

    await ask('What changed?')
    expect(startAsk).toHaveBeenCalledTimes(1)
    expect(startAsk.mock.calls[0]?.[0]).toEqual({
      requestId: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      ),
      question: 'What changed?',
    })
    const question = screen.getByText('What changed?')
    expect(answers()).toHaveLength(1)
    expect(state()).toBe('streaming')
    expect(
      question.compareDocumentPosition(answers()[0] as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    // the listener exists before the invoke, so an immediate chunk cannot be lost
    expect(onAskEvent.mock.invocationCallOrder[0]).toBeLessThan(
      startAsk.mock.invocationCallOrder[0] as number,
    )
  })

  // Pins: the question field rendering as invisible text with the focus ring across its label.
  it('renders the question field with a visible boundary and a placeholder', async () => {
    await mount()
    const input = screen.getByRole('textbox', { name: /ask/i })
    expect(input).toHaveAttribute('placeholder', 'What would you like to know?')
    expect(input.className).toMatch(/border-\[var\(--muted\)\]/)
    expect(input.className).toMatch(/rounded-\[var\(--r-field\)\]/)
    expect(input.className).toMatch(/w-full/)
    const form = input.closest('form') as HTMLFormElement
    expect(form.className).toMatch(/flex-col/)
    expect(form.className).toMatch(/gap-2/)
  })

  it('StrictMode starts nothing on mount and one listener per submitted ask', async () => {
    await mount(true)
    expect([startAsk.mock.calls.length, listeners.size]).toEqual([0, 0])
    await ask('q')
    expect([startAsk.mock.calls.length, listeners.size]).toEqual([1, 1])
  })

  it('shows chunk A before chunk B lands, then both in order', async () => {
    await mount()
    await ask('q')
    await emit(1, c(0, 'A'))
    expect(answers()[0]).toHaveTextContent('A')
    expect(answers()[0]).not.toHaveTextContent('AB')
    expect(state()).toBe('streaming')
    await emit(1, c(1, 'B'))
    expect(answers()[0]).toHaveTextContent('AB')
  })
})

describe('ask answer state from an event sequence', () => {
  type Want = {
    state: string
    text: string
    incomplete: boolean
    code?: string
    message?: RegExp
    cancel?: boolean
  }
  it.each<[string, Ev[], Want]>([
    // buffered/false-success: complete only on the end
    [
      'chunks then complete',
      [c(0, 'A'), c(1, 'B'), end(2, 'complete')],
      { state: 'complete', text: 'AB', incomplete: false },
    ],
    // an empty successful answer is still complete, not a spinner
    [
      'empty answer, complete',
      [end(0, 'complete')],
      { state: 'complete', text: '', incomplete: false },
    ],
    // silent failure: typed code and message instead of an empty answer
    [
      'error before the first chunk',
      [end(0, 'error', NET)],
      {
        state: 'failed',
        text: '',
        incomplete: true,
        code: 'MODEL_NETWORK',
        message: /did not answer/,
      },
    ],
    // lost partial text / false success
    [
      'error after A',
      [c(0, 'A'), end(1, 'error', NET)],
      {
        state: 'failed',
        text: 'A',
        incomplete: true,
        code: 'MODEL_NETWORK',
        message: /did not answer/,
      },
    ],
    // cancelled must differ from failed and complete and keep the partial
    [
      'cancelled after A',
      [c(0, 'A'), end(1, 'cancelled')],
      { state: 'cancelled', text: 'A', incomplete: true },
    ],
    // a length stop is shown as Truncated, ends as an error, never complete
    [
      'truncated stop',
      [c(0, 'A'), end(1, 'error', TRUNC)],
      {
        state: 'failed',
        text: 'A',
        incomplete: true,
        code: 'MODEL_INVALID_RESPONSE',
        message: /truncated/i,
      },
    ],
    // missing chunk: protocol error, partial kept, cancel requested
    [
      'seq gap (0 then 2)',
      [c(0, 'A'), c(2, 'B')],
      { state: 'failed', text: 'A', incomplete: true, cancel: true },
    ],
    // replayed chunk would double text
    [
      'duplicate seq',
      [c(0, 'A'), c(0, 'A')],
      { state: 'failed', text: 'A', incomplete: true, cancel: true },
    ],
    // the first event must be seq 0
    ['first seq is 1', [c(1, 'A')], { state: 'failed', text: '', incomplete: true, cancel: true }],
    // strict schema: unknown keys are malformed, not tolerated
    [
      'malformed event (extra key)',
      [c(0, 'A'), { ...c(1, 'B'), extra: 1 }],
      { state: 'failed', text: 'A', incomplete: true, cancel: true },
    ],
    // an end must not carry text
    [
      'end carrying text',
      [c(0, 'A'), { ...end(1, 'complete'), text: 'B' }],
      { state: 'failed', text: 'A', incomplete: true, cancel: true },
    ],
    // late events after the end must not mutate a finished answer
    [
      'chunk after complete',
      [c(0, 'A'), end(1, 'complete'), c(2, 'LATE')],
      { state: 'complete', text: 'A', incomplete: false },
    ],
    [
      'complete after error',
      [c(0, 'A'), end(1, 'error', NET), end(2, 'complete')],
      { state: 'failed', text: 'A', incomplete: true, code: 'MODEL_NETWORK' },
    ],
    [
      'chunk after cancelled',
      [c(0, 'A'), end(1, 'cancelled'), c(2, 'LATE')],
      { state: 'cancelled', text: 'A', incomplete: true },
    ],
  ])('%s', async (_n, events, want) => {
    await mount()
    await ask('q')
    for (const ev of events) await emit(1, ev)
    expect(state()).toBe(want.state)
    expect(answers()[0]?.textContent ?? '').toContain(want.text)
    if (!want.text) expect(answers()[0]?.textContent ?? '').not.toMatch(/LATE|\bA\b/)
    if (want.text === 'A') expect(answers()[0]?.textContent).not.toMatch(/LATE|AA|B/)
    expect(incomplete()).toBe(want.incomplete)
    if (want.code) expect(errCode(answers()[0])).toBe(want.code)
    if (want.message) expect(answers()[0]?.textContent).toMatch(want.message)
    if (want.state === 'failed' && want.message?.test('truncated'))
      expect(answers()[0]).toHaveTextContent(/truncated/i)
    expect(cancelAsk).toHaveBeenCalledTimes(want.cancel ? 1 : 0)
    if (want.cancel) expect(cancelAsk).toHaveBeenCalledWith({ requestId: idOf(1) })
    // a terminal answer owns no listener (leak) and only a done event may say complete
    expect(listeners.size).toBe(0)
  })

  // cross-talk: another request's events never touch this answer
  it('events for a different requestId are ignored', async () => {
    await mount()
    await ask('q')
    await emit(1, c(0, 'A'))
    await act(
      async () =>
        void (() => {
          for (const l of [...listeners]) l({ requestId: 'someone-else', ...c(0, 'ZZ') })
        })(),
    )
    await emit(1, c(1, 'B'))
    await emit(1, end(2, 'complete'))
    expect(answers()[0]).toHaveTextContent('AB')
    expect(answers()[0]).not.toHaveTextContent('ZZ')
    expect(state()).toBe('complete')
  })

  // the three terminals must be distinguishable in the DOM
  it('complete, error and cancelled answers carry three different states', async () => {
    await mount()
    const names = ['workbook.csv', '<img src=x onerror=alert(1)>', 'Source name unavailable']
    for (const [i, last] of [
      end(1, 'complete', { sources: names.map((name) => ({ name })) }),
      end(1, 'error', NET),
      end(1, 'cancelled'),
    ].entries()) {
      await ask(`q${i}`)
      await emit(i + 1, c(0, 'A'))
      await emit(i + 1, last)
    }
    expect(answers().map((_, i) => state(i))).toEqual(['complete', 'failed', 'cancelled'])
    expect(answers().map((_, i) => incomplete(i))).toEqual([false, true, true])
    expect([...(answers()[0]?.querySelectorAll('li') ?? [])].map((li) => li.textContent)).toEqual(
      names,
    )
    expect(answers()[0]?.querySelector('img')).toBeNull()
  })

  describe('blocked-call notice (unconfigured endpoint)', () => {
    const NOT_CONFIGURED = err(
      'MODEL_NOT_CONFIGURED',
      'No AI endpoint is saved; set the base URL in settings.',
    )
    const blocked = () => answers()[0]?.querySelector('[data-blocked="true"]') ?? null

    it('shows the blocked notice with the endpoint message only once the answer has failed', async () => {
      await mount()
      await ask('q')
      expect(state()).toBe('streaming')
      expect(blocked()).toBeNull()
      await emit(1, end(0, 'error', NOT_CONFIGURED))
      expect(state()).toBe('failed')
      expect(errCode(answers()[0])).toBe('MODEL_NOT_CONFIGURED')
      expect(answers()[0]).toHaveTextContent(NOT_CONFIGURED.error.message)
      expect(blocked()).toHaveTextContent('The call was blocked; nothing was sent.')
    })

    it('offers the way to settings instead of a dead end', async () => {
      const onOpenSettings = vi.fn()
      await mount(false, onOpenSettings)
      await ask('q')
      await emit(1, end(0, 'error', NOT_CONFIGURED))

      const prompt = answers()[0]?.querySelector('[data-ai-key-prompt]')
      expect(prompt).toHaveTextContent(NOT_CONFIGURED.error.message)
      fireEvent.click(within(prompt as HTMLElement).getByRole('button', { name: 'Add AI key' }))
      expect(onOpenSettings).toHaveBeenCalledTimes(1)
      expect(onOpenSettings).toHaveBeenCalledWith('ai-key')
    })

    it('does not claim a block for an ordinary failure', async () => {
      await mount()
      await ask('q')
      await emit(1, end(0, 'error', err('INTERNAL', 'Something broke.')))
      expect(state()).toBe('failed')
      expect(errCode(answers()[0])).toBe('INTERNAL')
      expect(answers()[0]).toHaveTextContent('Something broke.')
      expect(blocked()).toBeNull()
      expect(answers()[0]?.textContent).not.toMatch(/blocked|nothing was sent/i)
    })
  })

  describe('answer sources', () => {
    const listOf = (i = 0): (string | null)[] =>
      [...(answers()[i]?.querySelectorAll('li') ?? [])].map((li) => li.textContent)
    const heading = (i = 0) =>
      answers()[i]
        ? within(answers()[i] as HTMLElement).queryByRole('heading', { name: /sources/i })
        : null

    it.each<[string, Ev[]]>([
      // pins: an empty list is a claim, so it appears only after a complete end
      ['empty chunk then complete', [c(0, 'answer'), end(1, 'complete')]],
      ['complete with no chunk', [end(0, 'complete')]],
    ])('an empty source list (%s) says so without a list', async (_name, events) => {
      await mount()
      await ask('q')
      for (const event of events.slice(0, -1)) await emit(1, event)
      if (events.length > 1) {
        expect(heading()).toBeNull()
        expect(answers()[0]?.textContent).not.toMatch(/no sources|sources read/i)
      }
      await emit(1, events.at(-1) as Ev)
      expect(state()).toBe('complete')
      expect(heading()).not.toBeNull()
      expect(answers()[0]?.textContent).toContain('No sources read.')
      expect(answers()[0]?.querySelector('ul')).toBeNull()
      expect(listOf()).toEqual([])
    })

    it('trusts main: equal labels stay two entries and the fallback renders literally', async () => {
      await mount()
      await ask('q')
      await emit(
        1,
        end(0, 'complete', {
          sources: [{ name: 'Renewal' }, { name: 'Renewal' }, { name: 'Source name unavailable' }],
        }),
      )
      expect(listOf()).toEqual(['Renewal', 'Renewal', 'Source name unavailable'])
    })

    it.each<[string, Ev[]]>([
      ['a failure after a chunk', [c(0, 'partial'), end(1, 'error', NET)]],
      ['a cancellation after a chunk', [c(0, 'partial'), end(1, 'cancelled')]],
    ])('%s shows neither a list nor an empty-state claim', async (_name, events) => {
      await mount()
      await ask('q')
      for (const event of events) await emit(1, event)
      expect(state()).not.toBe('complete')
      expect(answers()[0]?.textContent).toContain('partial')
      expect(answers()[0]?.textContent).not.toMatch(/no sources|sources read/i)
      expect(heading()).toBeNull()
      expect(answers()[0]?.querySelector('ul')).toBeNull()
    })

    it('keeps interleaved requests and late events from crossing lists', async () => {
      await mount()
      await ask('first')
      await ask('second')
      await emit(2, c(0, 'second answer'))
      await emit(2, end(1, 'complete', { sources: [{ name: 'Renewal' }] }))
      await emit(1, c(0, 'first answer'))
      await emit(1, end(1, 'complete', { sources: [{ name: 'workbook.csv' }] }))
      await emit(1, end(2, 'complete', { sources: [{ name: 'Late source' }] }))
      expect(listOf(0)).toEqual(['workbook.csv'])
      expect(listOf(1)).toEqual(['Renewal'])
      expect(answers()[0]?.textContent).not.toContain('Late source')
    })
  })
})

describe('ask liveness: a missing end is a failure, never success', () => {
  type Act = 'resolveOk' | 'reject' | 'admissionError'
  it.each<[string, Act, number, string, string | undefined]>([
    // invoke settled ok but no end: 1 s of grace, then INTERNAL incomplete
    ['invoke resolves without an end (before 1 s)', 'resolveOk', 999, 'streaming', undefined],
    ['invoke resolves without an end (at 1 s)', 'resolveOk', 1000, 'failed', 'INTERNAL'],
    // rejected invoke: error now, no waiting for an end that cannot arrive
    ['invoke rejects', 'reject', 0, 'failed', 'INTERNAL'],
    // failed admission carries the typed envelope error immediately
    ['admission failure (queue full)', 'admissionError', 0, 'failed', 'ASK_QUEUE_FULL'],
  ])('%s', async (_n, how, ms, want, code) => {
    await mount()
    await ask('q')
    await emit(1, c(0, 'A'))
    await act(async () => {
      if (how === 'reject') invokes[0]?.reject(new Error('bridge down'))
      else
        invokes[0]?.resolve(
          how === 'resolveOk'
            ? { ok: true, data: { requestId: idOf(1) } }
            : {
                ok: false,
                error: { code: 'ASK_QUEUE_FULL', message: 'Too many questions are waiting.' },
              },
        )
    })
    await flush(ms)
    expect(state()).toBe(want)
    expect(state()).not.toBe('complete')
    if (code) {
      expect(errCode(answers()[0])).toBe(code)
      expect(answers()[0]).toHaveTextContent('A')
      expect(incomplete()).toBe(true)
      expect(listeners.size).toBe(0)
    }
    if (how === 'reject')
      expect(answers()[0]).toHaveTextContent('The main process did not respond.')
  })

  // transport hang: 30 s of silence fails the active request and asks main to cancel; events reset it
  it.each<[string, number, number, string]>([
    ['29.999 s of silence', 29_999, 0, 'streaming'],
    ['30 s of silence', 30_000, 1, 'failed'],
  ])('watchdog: %s', async (_n, ms, cancels, want) => {
    await mount()
    await ask('q')
    await flush(ms)
    expect([state(), cancelAsk.mock.calls.length]).toEqual([want, cancels])
    if (want === 'failed') expect(listeners.size).toBe(0)
  })

  it('a valid event resets the watchdog', async () => {
    await mount()
    await ask('q')
    await flush(20_000)
    await emit(1, c(0, 'A'))
    await flush(29_999)
    expect(state()).toBe('streaming')
    await flush(1)
    expect(state()).toBe('failed')
  })

  // a queued ask has no activation event: its watchdog starts only when the one before it is terminal
  it('queued ask arms its watchdog only after the previous ask is terminal', async () => {
    await mount()
    await ask('first')
    await ask('second')
    expect(answers().map((_, i) => state(i))).toEqual(['streaming', 'streaming'])
    await flush(30_000)
    expect(answers().map((_, i) => state(i))).toEqual(['failed', 'streaming'])
    await flush(29_999)
    expect(state(1)).toBe('streaming')
    await flush(1)
    expect(state(1)).toBe('failed')
  })
})

describe('ask queue, routing and cancel', () => {
  // overtaking: submission order kept, chunks routed by id even when the second finishes first
  it('two asks keep submission order and route chunks by id', async () => {
    await mount()
    await ask('first')
    await ask('second')
    expect(answers()).toHaveLength(2)
    await emit(2, c(0, 'B'))
    expect(answers()[0]).not.toHaveTextContent('B')
    expect(answers()[1]).toHaveTextContent('B')
    await emit(2, end(1, 'complete'))
    await emit(1, c(0, 'A'))
    expect(answers().map((_, i) => state(i))).toEqual(['streaming', 'complete'])
    expect(answers()[0]).toHaveTextContent('A')
    expect(answers()[1]).not.toHaveTextContent('A')
  })

  it('Cancel asks main to cancel that answer and the cancelled end keeps the partial text', async () => {
    await mount()
    await ask('q')
    await emit(1, c(0, 'A'))
    fireEvent.click(within(answers()[0] as HTMLElement).getByRole('button', { name: /cancel/i }))
    expect(cancelAsk).toHaveBeenCalledWith({ requestId: idOf(1) })
    await emit(1, end(1, 'cancelled'))
    expect([state(), incomplete(), listeners.size]).toEqual(['cancelled', true, 0])
    expect(answers()[0]).toHaveTextContent('A')
  })

  // stuck cancel: no end within 1 s (or a rejected cancel) still ends locally cancelled
  it.each<[string, () => Promise<unknown>]>([
    [
      'cancel resolves but no end arrives',
      async () => ({ ok: true, data: { requestId: 'x', cancelled: true } }),
    ],
    ['cancel invoke rejects', async () => Promise.reject(new Error('down'))],
  ])('%s: locally cancelled within 1 s, listener released', async (_n, impl) => {
    await mount()
    await ask('q')
    await emit(1, c(0, 'A'))
    cancelAsk.mockImplementation(impl as never)
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }))
    await flush(1000)
    expect([state(), listeners.size]).toEqual(['cancelled', 0])
    expect(answers()[0]).toHaveTextContent('A')
  })

  // lifecycle leak: leaving the view cancels active and queued asks and unsubscribes
  it('unmounting cancels every pending ask and removes every listener', async () => {
    const view = await mount()
    await ask('first')
    await ask('second')
    expect(listeners.size).toBe(2)
    view.unmount()
    expect(cancelAsk.mock.calls.map((x) => x[0].requestId).sort()).toEqual(
      [idOf(1), idOf(2)].sort(),
    )
    expect(listeners.size).toBe(0)
  })
})

describe('ask recovery: keep the question and retry', () => {
  const input = () => screen.getByRole('textbox', { name: /ask/i }) as HTMLInputElement
  const NOT_CONFIGURED = err(
    'MODEL_NOT_CONFIGURED',
    'No AI endpoint is saved; set the base URL in settings.',
  )

  it('restores the question after a mid-stream failure and keeps the partial text', async () => {
    await mount()
    await ask('What changed?')
    await emit(1, c(0, 'partial'))
    await emit(1, end(1, 'error', NET))
    expect(input()).toHaveValue('What changed?')
    expect(answers()[0]).toHaveTextContent('partial')
    expect(incomplete()).toBe(true)
  })

  it('restores the question when startAsk fails before any event', async () => {
    await mount()
    await ask('queued question')
    await act(async () =>
      invokes[0]?.resolve({
        ok: false,
        error: { code: 'ASK_QUEUE_FULL', message: 'Too many questions are waiting.' },
      }),
    )
    expect(input()).toHaveValue('queued question')
  })

  it('never overwrites text the user typed while the answer was streaming', async () => {
    await mount()
    await ask('q')
    fireEvent.change(input(), { target: { value: 'a new thought' } })
    await emit(1, end(0, 'error', NET))
    expect(input()).toHaveValue('a new thought')
  })

  it('leaves the composer empty after a cancellation', async () => {
    await mount()
    await ask('q')
    await emit(1, end(0, 'cancelled'))
    expect(input()).toHaveValue('')
  })

  it('Retry resubmits the failed question and is offered once per failure', async () => {
    await mount()
    await ask('q')
    await emit(1, c(0, 'A'))
    await emit(1, end(1, 'error', NET))
    const retry = within(answers()[0] as HTMLElement).getByRole('button', { name: /retry/i })
    expect(retry.className).toMatch(/border-\[var\(--muted\)\]/)
    fireEvent.click(retry)
    expect(startAsk).toHaveBeenCalledTimes(2)
    expect(startAsk.mock.calls[1]?.[0].question).toBe('q')
    expect(answers()).toHaveLength(2)
    expect(state(1)).toBe('streaming')
    expect(within(answers()[0] as HTMLElement).queryByRole('button', { name: /retry/i })).toBeNull()
    // The restored draft was the question; retrying consumes it instead of duplicating it.
    expect(input()).toHaveValue('')
    await emit(2, end(0, 'error', NET))
    expect(
      within(answers()[1] as HTMLElement).getByRole('button', { name: /retry/i }),
    ).toBeInTheDocument()
  })

  it('offers Settings, not Retry, for an unconfigured endpoint', async () => {
    await mount()
    await ask('q')
    await emit(1, end(0, 'error', NOT_CONFIGURED))
    expect(within(answers()[0] as HTMLElement).queryByRole('button', { name: /retry/i })).toBeNull()
    expect(answers()[0]?.querySelector('[data-ai-key-prompt]')).not.toBeNull()
    expect(input()).toHaveValue('q')
  })

  it('shares the restored question and Retry across two Ask surfaces using one store', async () => {
    const { AskView, createConversationStore } = (await import(
      './ask-view'
    )) as typeof import('./ask-view')
    const store = createConversationStore()
    render(
      <>
        <AskView store={store} />
        <AskView store={store} />
      </>,
    )
    const inputs = screen.getAllByRole('textbox', { name: /ask/i }) as HTMLInputElement[]
    fireEvent.change(inputs[0] as HTMLInputElement, { target: { value: 'shared' } })
    await act(async () => void fireEvent.submit(inputs[0]?.closest('form') as HTMLFormElement))
    await emit(1, end(0, 'error', NET))
    expect(inputs.map((field) => field.value)).toEqual(['shared', 'shared'])
    const retries = screen.getAllByRole('button', { name: /retry/i })
    expect(retries).toHaveLength(2)
    fireEvent.click(retries[0] as HTMLElement)
    expect(startAsk).toHaveBeenCalledTimes(2)
    expect(startAsk.mock.calls[1]?.[0].question).toBe('shared')
    expect(screen.queryAllByRole('button', { name: /retry/i })).toHaveLength(0)
  })
})

describe('ask accessibility: no speech flood', () => {
  it('rapid chunks update the answer, not the polite status, and raise no alert', async () => {
    await mount()
    await ask('q')
    const status = screen.getByRole('status')
    expect(status).toHaveAttribute('aria-live', 'polite')
    for (let i = 0; i < 60; i++) await emit(1, c(i, `tok${i} `))
    expect(answers()[0]).toHaveTextContent('tok59')
    expect(status).not.toHaveTextContent('tok')
    expect(answers()[0]?.closest('[aria-live]')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    await emit(1, end(60, 'complete'))
    expect(status.textContent?.trim()).not.toBe('')
  })
})

describe('ask holds and releases the face wait (D27/D43)', () => {
  const window_ = [0, 1, 10, 50, 500, DONE_DURATION_MS]
  const moods = async () => {
    const seen: string[] = []
    for (const ms of window_) {
      await flush(ms)
      seen.push(getSnapshot().mood)
    }
    return seen
  }
  it('holds working while streaming, even after the first chunk', async () => {
    await mount()
    await ask('q')
    await emit(1, c(0, 'A'))
    await flush(150)
    expect(getSnapshot().mood).toBe('working')
  })
  // error and cancel end quietly: no done, no blocked, nothing left in the store
  it.each<[string, Ev[]]>([
    ['error after a chunk', [c(0, 'A'), end(1, 'error', NET)]],
    ['error before any chunk', [end(0, 'error', NET)]],
    ['cancelled', [c(0, 'A'), end(1, 'cancelled')]],
  ])('%s releases quietly', async (_n, events) => {
    await mount()
    await ask('q')
    await flush(150)
    expect(getSnapshot().mood).toBe('working')
    for (const ev of events) await emit(1, ev)
    expect((await moods()).filter((m) => m !== 'idle')).toEqual([])
    expect(listFaceActivities()).toEqual([])
  })
})
