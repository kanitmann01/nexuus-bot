// RED tests for #40, renderer (spec-40-interfaces.md "Renderer", decisions D70/D73).
// ASSUMED: a complete answer renders a plain `Sources` heading plus a semantic unordered list,
// one `li` per received name in order; with `sources: []` it renders no list and no empty-state
// claim (issue comment, 2026-12-08: "the renderer then shows no sources list at all"); names are
// React text children, never markup.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AskView } from './ask-view'

type Ev = Record<string, unknown>
const c = (seq: number, text: string): Ev => ({ seq, type: 'chunk', text })
const end = (seq: number, reason: string, extra: Ev = {}): Ev => ({
  seq,
  type: 'end',
  reason,
  ...extra,
})
const complete = (seq: number, sources: { name: string }[]): Ev => end(seq, 'complete', { sources })
const NET = { error: { code: 'MODEL_NETWORK', message: 'The AI provider did not answer: reset' } }

const listeners = new Set<(event: unknown) => void>()
const startAsk = vi.fn<(request: { requestId: string; question: string }) => Promise<unknown>>(
  () => new Promise(() => {}),
)
const cancelAsk = vi.fn(async (request: { requestId: string }) => ({
  ok: true,
  data: { requestId: request.requestId, cancelled: true },
}))
const onAskEvent = vi.fn((callback: (event: unknown) => void) => {
  listeners.add(callback)
  return () => void listeners.delete(callback)
})

beforeEach(() => {
  vi.useFakeTimers()
  listeners.clear()
  startAsk.mockReset().mockImplementation(() => new Promise(() => {}))
  cancelAsk.mockReset().mockImplementation(async (request) => ({
    ok: true,
    data: { requestId: request.requestId, cancelled: true },
  }))
  onAskEvent.mockClear()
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
const emit = async (n: number, event: Ev) =>
  act(async () => {
    for (const listener of [...listeners]) listener({ requestId: idOf(n), ...event })
  })
const mount = () => render(<AskView />)
const ask = async (text: string) => {
  const input = screen.getByRole('textbox', { name: /ask/i }) as HTMLInputElement
  fireEvent.change(input, { target: { value: text } })
  await act(async () => void fireEvent.submit(input.closest('form') as HTMLFormElement))
}
const answers = () => [...document.querySelectorAll<HTMLElement>('[data-answer-state]')]
const answerAt = (i = 0) => answers()[i] as HTMLElement
const state = (i = 0) => answerAt(i).getAttribute('data-answer-state')
const listOf = (i = 0): string[] =>
  [...answerAt(i).querySelectorAll('li')].map((item) => item.textContent ?? '')
const sourcesHeading = (i = 0) => within(answerAt(i)).queryByRole('heading', { name: /sources/i })
const listElement = (i = 0) => answerAt(i).querySelector('ul')

describe('ask answer sources: a complete answer names what it read', () => {
  it('renders the received names as an ordered semantic list under a Sources heading', async () => {
    // pins: missing, reordered or invented source names on a complete answer
    mount()
    await ask('q')
    await emit(1, c(0, 'answer'))
    await emit(1, complete(1, [{ name: 'workbook.csv' }, { name: 'Renewal' }]))

    expect(state()).toBe('complete')
    expect(sourcesHeading()).not.toBeNull()
    expect(sourcesHeading()?.textContent).toMatch(/sources/i)
    expect(listElement()).not.toBeNull()
    expect(listOf()).toEqual(['workbook.csv', 'Renewal'])
  })

  it('trusts main: two entries with the same label stay two entries', async () => {
    // pins: the renderer collapsing duplicate-looking names main already deduped by identity
    mount()
    await ask('q')
    await emit(1, complete(0, [{ name: 'Renewal' }, { name: 'Renewal' }]))

    expect(listOf()).toEqual(['Renewal', 'Renewal'])
  })

  it.each<[string, Ev[]]>([
    // pins: a false empty state on an answer that read nothing
    ['empty chunk then complete', [c(0, 'answer'), complete(1, [])]],
    // pins: an invented "no sources" claim when nothing was read
    ['complete with no chunk', [complete(0, [])]],
  ])('%s shows no sources list and no empty-state claim', async (_name, events) => {
    mount()
    await ask('q')
    for (const event of events) await emit(1, event)

    expect(state()).toBe('complete')
    expect(answerAt().textContent).not.toMatch(/no sources|sources read/i)
    expect(sourcesHeading()).toBeNull()
    expect(listElement()).toBeNull()
    expect(answerAt().querySelectorAll('li')).toHaveLength(0)
  })

  it('renders an HTML-looking name as literal text and creates no element', async () => {
    // pins: source names injected as markup
    const name = '<img src=x onerror=alert(1)>'
    mount()
    await ask('q')
    await emit(1, complete(0, [{ name }]))

    expect(answerAt().textContent).toContain(name)
    expect(answerAt().querySelector('img')).toBeNull()
    expect(document.querySelector('img')).toBeNull()
    expect(listOf()).toEqual([name])
  })

  it('renders the unavailable-name fallback literally', async () => {
    // pins: a fallback name turned into a path, an id or an empty item
    mount()
    await ask('q')
    await emit(1, complete(0, [{ name: 'Source name unavailable' }]))

    expect(listOf()).toEqual(['Source name unavailable'])
    expect(listOf()[0]).not.toMatch(/[/\\]/)
  })

  it.each<[string, Ev[]]>([
    // pins: a failure claiming which sources it read
    ['a failure after a chunk', [c(0, 'partial'), end(1, 'error', NET)]],
    // pins: a cancellation claiming which sources it read
    ['a cancellation after a chunk', [c(0, 'partial'), end(1, 'cancelled')]],
  ])('%s shows neither a list nor an empty-state claim', async (_name, events) => {
    mount()
    await ask('q')
    for (const event of events) await emit(1, event)

    expect(state()).not.toBe('complete')
    expect(answerAt().textContent).toContain('partial')
    expect(answerAt().textContent).not.toMatch(/no sources|sources read/i)
    expect(sourcesHeading()).toBeNull()
    expect(listElement()).toBeNull()
  })
})

describe('ask answer sources: request-local', () => {
  it('interleaved request ids keep each answer to its own list', async () => {
    // pins: cross-request attribution when two answers stream at once
    mount()
    await ask('first')
    await ask('second')
    await emit(2, c(0, 'second answer'))
    await emit(2, complete(1, [{ name: 'Renewal' }]))
    await emit(1, c(0, 'first answer'))
    await emit(1, complete(1, [{ name: 'workbook.csv' }, { name: 'Renewal' }]))

    expect(state(0)).toBe('complete')
    expect(state(1)).toBe('complete')
    expect(listOf(0)).toEqual(['workbook.csv', 'Renewal'])
    expect(listOf(1)).toEqual(['Renewal'])
  })

  it('late events cannot alter a terminal answer list', async () => {
    // pins: a late end relabelling an already-finished answer
    mount()
    await ask('q')
    await emit(1, complete(0, [{ name: 'workbook.csv' }]))
    await emit(1, complete(1, [{ name: 'Late source' }]))
    await emit(1, c(2, 'late text'))

    expect(state()).toBe('complete')
    expect(listOf()).toEqual(['workbook.csv'])
    expect(answerAt().textContent).not.toContain('Late source')
  })
})
