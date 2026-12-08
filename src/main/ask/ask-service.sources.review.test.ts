// @vitest-environment node
// Checker-authored review tests for #40: the gatherer's lifecycle inside the ask service.
import { EventEmitter } from 'node:events'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAskService } from './ask-service'

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
type Ev = { type: string; reason?: string; sources?: { name: string }[] }
class Sender extends EventEmitter {
  sent: Ev[] = []
  send = vi.fn((_channel: string, event: Ev) => void this.sent.push(event))
  isDestroyed = () => false
}
const endsOf = (sender: Sender): Ev[] => sender.sent.filter((event) => event.type === 'end')

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

/** One provider call parks until released, so later requests queue behind it. */
const make = (gatherContext: () => { text: string; sources: { name: string }[] }) => {
  const calls: string[] = []
  const log: string[] = []
  let release = (): void => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const stream = vi.fn((prompt: string) => {
    log.push('stream')
    calls.push(prompt)
    return (async function* () {
      if (calls.length === 1) await gate
      yield { type: 'text', text: 'a' }
      yield { type: 'complete' }
    })()
  })
  const service = createAskService({
    provider: { chat: vi.fn(), stream } as never,
    navigationTargets: { appFileUrl: APP_URL, devServerUrl: undefined },
    gatherContext: () => {
      log.push('gather')
      return gatherContext()
    },
  })
  const sender = new Sender()
  const start = (n: number, payload: unknown = { requestId: id(n), question: 'q' }, url = APP_URL) =>
    service.start({ sender: sender as never, senderUrl: url, payload })
  return { service, sender, start, calls, log, release: () => release() }
}

describe('ask service gatherer lifecycle (review)', () => {
  it.each<[string, (h: ReturnType<typeof make>) => Promise<unknown>]>([
    // pins: a gatherer read (workbook snapshot write!) spent on a payload that is rejected
    ['an invalid payload', (h) => h.start(1, { requestId: 'nope', question: '' })],
    ['an untrusted sender', (h) => h.start(1, undefined, 'https://evil.example/')],
    [
      'a duplicate request id',
      async (h) => {
        await h.start(1)
        await vi.advanceTimersByTimeAsync(60)
        const before = h.log.length
        await h.start(1)
        h.log.splice(0, before) // only what the duplicate added
        return undefined
      },
    ],
  ])('%s never calls the gatherer', async (_name, act) => {
    const harness = make(() => ({ text: 'ctx', sources: [{ name: 'workbook.csv' }] }))
    harness.release()
    await act(harness)
    await vi.advanceTimersByTimeAsync(60)
    expect(harness.log).not.toContain('gather')
  })

  it('a queue-full rejection never calls the gatherer', async () => {
    // pins: gathering before the queue-capacity check
    const harness = make(() => ({ text: '', sources: [] }))
    void harness.start(1)
    for (let n = 2; n <= 11; n++) void harness.start(n)
    const gathered = harness.log.filter((entry) => entry === 'gather').length
    const rejected = await harness.start(12)
    expect(rejected).toMatchObject({ ok: false })
    expect(harness.log.filter((entry) => entry === 'gather')).toHaveLength(gathered)
    expect(gathered).toBe(11)
  })

  it('gathers before the stream starts, once per accepted request, never again at run time', async () => {
    // pins: lazy/late gathering, or a second read when a queued request finally runs
    const harness = make(() => ({ text: 'ctx', sources: [{ name: 'workbook.csv' }] }))
    void harness.start(1)
    void harness.start(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(harness.log).toEqual(['gather', 'stream', 'gather'])
    harness.release()
    await vi.advanceTimersByTimeAsync(200)
    expect(harness.log).toEqual(['gather', 'stream', 'gather', 'stream'])
    expect(endsOf(harness.sender).map((event) => event.reason)).toEqual(['complete', 'complete'])
  })

  it('a queued request keeps the snapshot taken when it was accepted', async () => {
    // pins: a folder switch after the read relabelling a queued answer
    let folder = 'one'
    const harness = make(() => ({
      text: `ctx-${folder}`,
      sources: [{ name: `source-${folder}` }],
    }))
    void harness.start(1)
    void harness.start(2)
    folder = 'two'
    harness.release()
    await vi.advanceTimersByTimeAsync(200)

    expect(harness.calls[1]).toBe('ctx-one\n\nq')
    expect(endsOf(harness.sender)[1]?.sources).toEqual([{ name: 'source-one' }])
  })

  it('cancelling a queued request neither re-gathers nor reaches the provider', async () => {
    // pins: gathering (or streaming) after a cancel
    const harness = make(() => ({ text: 'ctx', sources: [{ name: 'workbook.csv' }] }))
    void harness.start(1)
    void harness.start(2)
    harness.service.cancel({
      sender: harness.sender as never,
      senderUrl: APP_URL,
      payload: { requestId: id(2) },
    })
    harness.release()
    await vi.advanceTimersByTimeAsync(200)

    expect(harness.log.filter((entry) => entry === 'gather')).toHaveLength(2)
    expect(harness.calls).toHaveLength(1)
    const cancelled = endsOf(harness.sender).find((event) => event.reason === 'cancelled')
    expect(cancelled).toBeDefined()
    expect(cancelled).not.toHaveProperty('sources')
  })
})
