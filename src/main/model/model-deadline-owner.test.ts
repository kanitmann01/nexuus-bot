// @vitest-environment node
// RED tests for #40 folded #133 (issue comment "Folded in from #133"; D73/D77): the ask deadlines
// have exactly ONE owner. `model-stream.ts` may not keep a second copy of the 15 s / 120 s values
// or of their messages that can drift from `ask-service.ts`.
//
// Permitted shapes, and why the structural rows accept both:
//   1. delete the stream copy - ask-service.ts is the only owner; or
//   2. extract one shared module and import from it in both places - the only file that mentions
//      the values/messages is that module.
// Both shapes fail the same way if a second copy reappears.
import { EventEmitter } from 'node:events'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAskService } from './../ask/ask-service'

const ROOT = resolve(import.meta.dirname, '..', '..', '..')
const MAIN = join(ROOT, 'src', 'main')
const STREAM = join(MAIN, 'model', 'model-stream.ts')
const SERVICE = join(MAIN, 'ask', 'ask-service.ts')

/** One literal per duplicated thing today: both numbers and both user-facing messages. */
const DEADLINE_MARKERS = [
  '15_000',
  '120_000',
  'did not answer within 15 seconds',
  '120-second overall limit',
] as const

const sources = (): { path: string; text: string }[] =>
  (readdirSync(MAIN, { recursive: true }) as string[])
    .filter((entry) => entry.endsWith('.ts') && !entry.includes('.test.'))
    .map((entry) => ({ path: join(MAIN, entry), text: readFileSync(join(MAIN, entry), 'utf8') }))

const owners = (): string[] =>
  sources()
    .filter((file) => DEADLINE_MARKERS.some((marker) => file.text.includes(marker)))
    .map((file) => relative(ROOT, file.path))
    .sort()

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()

describe('ask deadlines: exactly one owner', () => {
  it('no second copy of the deadline values or messages exists under src/main', () => {
    // pins: a duplicated 15 s / 120 s deadline (values or messages) that can drift
    const found = owners()
    expect(
      found,
      `expected one owner of ${DEADLINE_MARKERS.join(' / ')}, found: ${found.join(', ')}`,
    ).toHaveLength(1)
  })

  it('model-stream.ts does not inline a deadline copy unless it is the sole owner', () => {
    // pins: the stream adapter growing its own deadline literals again
    const streamText = readFileSync(STREAM, 'utf8')
    const serviceText = readFileSync(SERVICE, 'utf8')
    const streamCopy = DEADLINE_MARKERS.filter((marker) => streamText.includes(marker))
    const soleOwner = owners()

    if (soleOwner.length === 1 && soleOwner[0] === relative(ROOT, STREAM)) {
      // shape 2 with the stream as the owner: the service must import, never redefine
      expect(DEADLINE_MARKERS.filter((marker) => serviceText.includes(marker))).toEqual([])
    } else {
      expect(streamCopy).toEqual([])
    }
  })

  it('model-stream.ts schedules no deadline of its own with a numeric literal', () => {
    // pins: a stream-owned setTimeout with a hardcoded delay
    const streamText = readFileSync(STREAM, 'utf8')
    expect(streamText).not.toMatch(/setTimeout\([\s\S]{0,120}?\b(15_000|15000|120_000|120000)\b/)
  })
})

class Sender extends EventEmitter {
  sent: { type: string; reason?: string; error?: { code: string } }[] = []
  send = vi.fn((_channel: string, event: (typeof this.sent)[number]) => {
    this.sent.push(event)
  })
  isDestroyed = () => false
}

describe('ask deadlines: the service still owns the 120 s ceiling', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('a provider that yields a part every 5 s is ended MODEL_TIMEOUT at 120 s', async () => {
    // pins: the overall ceiling depending on idle firing (D73 false green) or on the stream adapter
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
})
