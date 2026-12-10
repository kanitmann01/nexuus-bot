// #218 round 2: every failure path hands the question back, and Retry owns the
// restored draft it consumes. Kept separate from the locked #39 suite and the
// verifier's review suite.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AskDrawer } from './ask-drawer'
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
const TRUNC = err('MODEL_INVALID_RESPONSE', 'The answer was truncated.')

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
const emit = async (n: number, ev: Ev) =>
  act(async () => {
    for (const listener of [...listeners]) listener({ requestId: idOf(n), ...ev })
  })
const input = () => screen.getByRole('textbox', { name: /ask/i }) as HTMLInputElement
const ask = async (text: string) => {
  const field = input()
  fireEvent.change(field, { target: { value: text } })
  await act(async () => void fireEvent.submit(field.closest('form') as HTMLFormElement))
}
const answers = () => [...document.querySelectorAll<HTMLElement>('[data-answer-state]')]
const state = (i = 0) => answers()[i]?.getAttribute('data-answer-state')
const incomplete = (i = 0) => /incomplete/i.test(answers()[i]?.textContent ?? '')

describe('ask recovery: every failure path restores the question (#218)', () => {
  it('restores it when the startAsk invoke rejects', async () => {
    startAsk.mockRejectedValueOnce(new Error('bridge down'))
    render(<AskView />)
    await ask('rejected question')
    await flush()
    expect([state(), incomplete(), input().value]).toEqual(['failed', true, 'rejected question'])
  })

  it('restores it when startAsk throws synchronously', async () => {
    startAsk.mockImplementationOnce(() => {
      throw new Error('no bridge')
    })
    render(<AskView />)
    await ask('sync question')
    await flush()
    expect([state(), incomplete(), input().value]).toEqual(['failed', true, 'sync question'])
  })

  it('restores it when the invoke resolves ok but no end arrives within the 1 s grace', async () => {
    render(<AskView />)
    await ask('grace question')
    await act(async () => invokes[0]?.resolve({ ok: true, data: { requestId: idOf(1) } }))
    await flush(999)
    expect([state(), input().value]).toEqual(['streaming', ''])
    await flush(1)
    expect([state(), incomplete(), input().value]).toEqual(['failed', true, 'grace question'])
  })

  it('restores it when the 30 s watchdog fails a silent stream', async () => {
    render(<AskView />)
    await ask('watchdog question')
    await flush(30_000)
    expect([state(), incomplete(), input().value]).toEqual(['failed', true, 'watchdog question'])
  })

  it('restores it on a seq gap, keeping the partial text above Incomplete', async () => {
    render(<AskView />)
    await ask('gap question')
    await emit(1, c(0, 'partial'))
    await emit(1, c(2, 'out of order'))
    expect([state(), incomplete(), input().value]).toEqual(['failed', true, 'gap question'])
    expect(answers()[0]).toHaveTextContent('partial')
    expect(answers()[0]).not.toHaveTextContent('out of order')
  })
})

describe('ask recovery: Retry owns the restored draft (#218)', () => {
  it('a retry of a queued failure consumes the older restored draft', async () => {
    render(<AskView />)
    await ask('first')
    await ask('second')
    await emit(1, end(0, 'error', NET))
    await emit(2, end(0, 'error', NET))
    expect(input()).toHaveValue('first')
    fireEvent.click(within(answers()[1] as HTMLElement).getByRole('button', { name: /retry/i }))
    expect(startAsk.mock.calls[2]?.[0].question).toBe('second')
    expect(input()).toHaveValue('')
  })

  it('keeps text the user typed after the restore', async () => {
    render(<AskView />)
    await ask('q')
    await emit(1, end(0, 'error', NET))
    fireEvent.change(input(), { target: { value: 'edited after restore' } })
    fireEvent.click(within(answers()[0] as HTMLElement).getByRole('button', { name: /retry/i }))
    expect(startAsk.mock.calls[1]?.[0].question).toBe('q')
    expect(input()).toHaveValue('edited after restore')
  })

  it('retires an older Retry once a newer answer asks the same question', async () => {
    render(<AskView />)
    await ask('same')
    await emit(1, end(0, 'error', NET))
    await ask('same')
    expect(within(answers()[0] as HTMLElement).queryByRole('button', { name: /retry/i })).toBeNull()
  })

  it('does not offer a dead-end Retry for an unauthorized key', async () => {
    render(<AskView />)
    await ask('q')
    await emit(1, end(0, 'error', err('MODEL_UNAUTHORIZED', 'The AI key was rejected.')))
    expect(within(answers()[0] as HTMLElement).queryByRole('button', { name: /retry/i })).toBeNull()
    expect(answers()[0]).toHaveTextContent('The AI key was rejected.')
  })

  it('says truncated once, in the Incomplete marker', async () => {
    render(<AskView />)
    await ask('q')
    await emit(1, c(0, 'A'))
    await emit(1, end(1, 'error', TRUNC))
    expect((answers()[0]?.textContent ?? '').match(/truncated/gi)).toHaveLength(1)
  })

  it('recovers identically on the Desk view and the shortcut drawer', async () => {
    const store = createConversationStore()
    render(
      <>
        <AskView store={store} />
        <AskDrawer store={store} focusSignal={0} onClose={() => {}} onOpenSettings={() => {}} />
      </>,
    )
    const fields = screen.getAllByRole('textbox', { name: /ask/i }) as HTMLInputElement[]
    fireEvent.change(fields[0] as HTMLInputElement, { target: { value: 'shared question' } })
    await act(async () => void fireEvent.submit(fields[0]?.closest('form') as HTMLFormElement))
    await emit(1, end(0, 'error', NET))
    expect(fields.map((field) => field.value)).toEqual(['shared question', 'shared question'])
    const drawer = screen.getByRole('dialog', { name: /ask conversation/i })
    fireEvent.click(within(drawer).getByRole('button', { name: /retry/i }))
    expect(startAsk).toHaveBeenCalledTimes(2)
    expect(startAsk.mock.calls[1]?.[0].question).toBe('shared question')
  })
})
