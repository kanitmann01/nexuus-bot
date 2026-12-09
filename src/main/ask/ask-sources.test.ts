// @vitest-environment node
import { EventEmitter } from 'node:events'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkbookDeltaError } from '../workbook/workbook-delta-service'
import { createAskService } from './ask-service'

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
type Context = { text: string; sources: { name: string }[] }
type End = { type: string; reason?: string; sources?: { name: string }[] }
class Sender extends EventEmitter {
  sent: End[] = []
  send = vi.fn((_channel: string, event: End) => void this.sent.push(event))
  isDestroyed = () => false
}
const make = (gatherContext?: () => Context) => {
  const sender = new Sender()
  const prompts: string[] = []
  const stream = vi.fn((prompt: string) => {
    prompts.push(prompt)
    return (async function* () {
      yield { type: 'text', text: 'answer' }
      yield { type: 'complete' }
    })()
  })
  const service = createAskService({
    provider: { chat: vi.fn(), stream } as never,
    navigationTargets: { appFileUrl: APP_URL, devServerUrl: undefined },
    ...(gatherContext ? { gatherContext } : {}),
  })
  const start = (n: number) =>
    service.start({
      sender: sender as never,
      senderUrl: APP_URL,
      payload: { requestId: id(n), question: 'q' },
    })
  const ends = (): End[] => sender.sent.filter((event) => event.type === 'end')
  return { prompts, start, ends, sender, service }
}
it('puts each block before its question and gathers once per request', async () => {
  const contexts: Context[] = [
    { text: 'first', sources: [{ name: 'workbook.csv' }] },
    { text: 'second', sources: [{ name: 'Renewal' }] },
  ]
  const gather = vi.fn(() => contexts.shift() ?? { text: '', sources: [] })
  const { prompts, start, ends } = make(gather)
  await Promise.all([start(1), start(2)])
  expect(gather).toHaveBeenCalledTimes(2)
  expect(prompts).toEqual(['first\n\nq', 'second\n\nq'])
  expect(ends().map((end) => end.sources?.[0]?.name)).toEqual(['workbook.csv', 'Renewal'])
})
it('never fails the answer when the gatherer throws a context read error', async () => {
  const gather = () => {
    throw new WorkbookDeltaError('invalid_csv', 'unavailable')
  }
  const { prompts, start, ends } = make(gather)
  await start(1)
  expect(prompts).toEqual(['q'])
  expect(ends()[0]).toMatchObject({ reason: 'complete', sources: [] })
})

// Restored from the locked RED suite and the checker review: the gatherer runs once per
// *accepted* request, before the stream, and never for a rejected, duplicate or queued-later one.
describe('ask service gatherer lifecycle', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const gated = (gather: () => Context) => {
    const sender = new Sender()
    const log: string[] = []
    const prompts: string[] = []
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const stream = vi.fn((prompt: string) => {
      log.push('stream')
      prompts.push(prompt)
      const first = prompts.length === 1
      return (async function* () {
        if (first) await gate
        yield { type: 'text', text: 'answer' }
        yield { type: 'complete' }
      })()
    })
    const service = createAskService({
      provider: { chat: vi.fn(), stream } as never,
      navigationTargets: { appFileUrl: APP_URL, devServerUrl: undefined },
      gatherContext: () => {
        log.push('gather')
        return gather()
      },
    })
    const start = (
      n: number,
      payload: unknown = { requestId: id(n), question: 'q' },
      url = APP_URL,
    ) => service.start({ sender: sender as never, senderUrl: url, payload })
    const ends = (): End[] => sender.sent.filter((event) => event.type === 'end')
    return { sender, service, start, ends, log, prompts, release: () => release() }
  }

  it.each<[string, (h: ReturnType<typeof gated>) => Promise<unknown>]>([
    ['an invalid payload', (h) => h.start(1, { requestId: 'nope', question: '' })],
    ['an untrusted sender', (h) => h.start(1, undefined, 'https://evil.example/')],
    [
      'a duplicate request id',
      async (h) => {
        await h.start(1)
        await vi.advanceTimersByTimeAsync(60)
        const before = h.log.length
        await h.start(1)
        h.log.splice(0, before)
      },
    ],
  ])('%s never calls the gatherer', async (_name, act) => {
    const harness = gated(() => ({ text: 'ctx', sources: [{ name: 'workbook.csv' }] }))
    harness.release()
    await act(harness)
    await vi.advanceTimersByTimeAsync(60)
    expect(harness.log).not.toContain('gather')
  })

  it('a queue-full rejection never calls the gatherer', async () => {
    const harness = gated(() => ({ text: '', sources: [] }))
    void harness.start(1)
    for (let n = 2; n <= 11; n++) void harness.start(n)
    const gathered = harness.log.filter((entry) => entry === 'gather').length
    const rejected = await harness.start(12)
    expect(rejected).toMatchObject({ ok: false })
    expect(harness.log.filter((entry) => entry === 'gather')).toHaveLength(gathered)
    expect(gathered).toBe(11)
  })

  it('gathers before the stream starts, once per accepted request, never again at run time', async () => {
    const harness = gated(() => ({ text: 'ctx', sources: [{ name: 'workbook.csv' }] }))
    void harness.start(1)
    void harness.start(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(harness.log).toEqual(['gather', 'stream', 'gather'])
    harness.release()
    await vi.advanceTimersByTimeAsync(200)
    expect(harness.log).toEqual(['gather', 'stream', 'gather', 'stream'])
    expect(harness.ends().map((event) => event.reason)).toEqual(['complete', 'complete'])
  })

  it('a queued request keeps the snapshot taken when it was accepted', async () => {
    let folder = 'one'
    const harness = gated(() => ({
      text: `ctx-${folder}`,
      sources: [{ name: `source-${folder}` }],
    }))
    void harness.start(1)
    void harness.start(2)
    folder = 'two'
    harness.release()
    await vi.advanceTimersByTimeAsync(200)

    expect(harness.prompts[1]).toBe('ctx-one\n\nq')
    expect(harness.ends()[1]?.sources).toEqual([{ name: 'source-one' }])
  })

  it('cancelling a queued request neither re-gathers nor reaches the provider', async () => {
    const harness = gated(() => ({ text: 'ctx', sources: [{ name: 'workbook.csv' }] }))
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
    expect(harness.prompts).toHaveLength(1)
    const cancelled = harness.ends().find((event) => event.reason === 'cancelled')
    expect(cancelled).toBeDefined()
    expect(cancelled).not.toHaveProperty('sources')
  })

  it.each<[string, 'error' | 'cancelled']>([
    ['an error end', 'error'],
    ['a cancelled end', 'cancelled'],
  ])('%s carries no sources field at all', async (_name, reason) => {
    const harness = gated(() => ({ text: 'ctx', sources: [{ name: 'workbook.csv' }] }))
    // Replace the provider with one that fails or never finishes after a chunk.
    const failing = createAskService({
      provider: {
        chat: vi.fn(),
        stream: (() =>
          (async function* () {
            yield { type: 'text', text: 'partial' }
            if (reason === 'error')
              yield { type: 'error', error: { kind: 'network', message: 'x' } }
            else await new Promise<never>(() => {})
          })()) as never,
      } as never,
      navigationTargets: { appFileUrl: APP_URL, devServerUrl: undefined },
      gatherContext: () => ({ text: 'ctx', sources: [{ name: 'workbook.csv' }] }),
    })
    const settled = failing.start({
      sender: harness.sender as never,
      senderUrl: APP_URL,
      payload: { requestId: id(1), question: 'q' },
    })
    await vi.advanceTimersByTimeAsync(60)
    if (reason === 'cancelled')
      failing.cancel({
        sender: harness.sender as never,
        senderUrl: APP_URL,
        payload: { requestId: id(1) },
      })
    await settled
    const end = harness.ends()[0]
    expect(end?.reason).toBe(reason)
    expect(end).not.toHaveProperty('sources')
  })
})
