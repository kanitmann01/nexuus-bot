// @vitest-environment node
import { EventEmitter } from 'node:events'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAskService } from '../ask/ask-service'
import { createModelClient } from './model-client'

const ROOT = resolve(import.meta.dirname, '..', '..', '..')
const MAIN = join(ROOT, 'src', 'main')
const MARKERS = [
  '15_000',
  '120_000',
  'did not answer within 15 seconds',
  '120-second overall limit',
]
it('has exactly one deadline owner, the neutral deadline module', () => {
  const owners = (readdirSync(MAIN, { recursive: true }) as string[])
    .filter((entry) => entry.endsWith('.ts') && !entry.includes('.test.'))
    .map((entry) => ({ entry, text: readFileSync(join(MAIN, entry), 'utf8') }))
    .filter(({ text }) => MARKERS.some((marker) => text.includes(marker)))
    .map(({ entry }) => relative(ROOT, join(MAIN, entry)))
  expect(owners).toEqual([join('src', 'main', 'deadlines.ts')])
})

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
class Sender extends EventEmitter {
  sent: { type: string; reason?: string; error?: { code: string } }[] = []
  send = vi.fn((_channel: string, event: (typeof this.sent)[number]) => {
    this.sent.push(event)
  })
  isDestroyed = () => false
}

describe('ask deadlines: the service owns the timers', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('a provider that yields a part every 5 s is ended MODEL_TIMEOUT at 120 s', async () => {
    // pins: the overall ceiling depending on idle firing, or on the stream adapter owning it
    const sender = new Sender()
    const service = createAskService({
      provider: {
        chat: vi.fn(),
        stream: ((_q: string) => {
          const parts = (async function* () {
            for (;;) {
              yield { type: 'text', text: 'x' }
              await new Promise((resolve) => setTimeout(resolve, 5_000))
            }
          })()
          return parts
        }) as never,
      } as never,
      navigationTargets: { appFileUrl: APP_URL, devServerUrl: undefined },
    })
    void service.start({
      sender: sender as never,
      senderUrl: APP_URL,
      payload: { requestId: '00000000-0000-4000-8000-000000000001', question: 'q' },
    })

    await vi.advanceTimersByTimeAsync(115_000)
    expect(sender.sent.filter((event) => event.type === 'end')).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(5_001)
    const ends = sender.sent.filter((event) => event.type === 'end')
    expect(ends).toHaveLength(1)
    expect(ends[0]?.reason).toBe('error')
    expect(ends[0]?.error?.code).toBe('MODEL_TIMEOUT')
  })

  it('a silent provider is not timed out by the stream itself when activity is supplied', async () => {
    // pins: a second 15 s / 120 s deadline owner re-armed inside model-stream.ts
    const model = createModelClient({
      readConfig: () => ({ baseUrl: 'https://example.test', model: 'm', apiKey: 'k' }),
      timeoutMs: 1000,
      fetch: async (_url, init) =>
        new Response(
          new ReadableStream({
            start(controller) {
              init?.signal?.addEventListener('abort', () =>
                controller.error(new DOMException('aborted', 'AbortError')),
              )
            },
          }),
        ),
    })
    const signal = new AbortController()
    let settled = false
    const pending = model
      .stream?.('q', signal.signal, () => {})
      [Symbol.asyncIterator]()
      .next()
      .then(() => {
        settled = true
      })
    await vi.advanceTimersByTimeAsync(130_000)
    expect(settled).toBe(false)
    signal.abort()
    await pending
  })
})
