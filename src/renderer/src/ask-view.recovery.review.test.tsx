// Verifier review tests for #218 (ask recovery): restore the question on failure, Retry,
// and one shared ConversationStore across Ask surfaces. Deliberately additive: the locked
// #39 RED suite (ask-view.test.tsx) is not edited; this file owns the recovery coverage.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AskView, createConversationStore } from './ask-view'
import { resetFaceStore } from './face/store'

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
const NET = err('MODEL_NETWORK', 'The AI provider did not answer: reset')
const NOT_CONFIGURED = err(
  'MODEL_NOT_CONFIGURED',
  'No AI endpoint is saved; set the base URL in settings.',
)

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
const emit = async (n: number, ev: Ev) =>
  act(async () => {
    for (const l of [...listeners]) l({ requestId: idOf(n), ...ev })
  })
const mount = async () => render(<AskView />)
const input = () => screen.getByRole('textbox', { name: /ask/i }) as HTMLInputElement
const ask = async (text: string) => {
  fireEvent.change(input(), { target: { value: text } })
  await act(async () => void fireEvent.submit(input().closest('form') as HTMLFormElement))
}
const answers = () => [...document.querySelectorAll<HTMLElement>('[data-answer-state]')]
const state = (i = 0) => answers()[i]?.getAttribute('data-answer-state')
const incomplete = (i = 0) => /incomplete/i.test(answers()[i]?.textContent ?? '')

describe('ask recovery: keep the question and retry (#218)', () => {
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

  it('keeps the first restored question when a second ask also fails', async () => {
    await mount()
    await ask('first')
    await ask('second')
    await emit(1, end(0, 'error', NET))
    expect(input()).toHaveValue('first')
    await emit(2, end(0, 'error', NET))
    // A restored draft is the user's text: the later failure must not clobber it.
    expect(input()).toHaveValue('first')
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
