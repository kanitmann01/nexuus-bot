// @vitest-environment node
// RED tests for #40, main integration (issue comment "Scope decision: #40 must consume context").
// The seam under test is the existing #39 provider seam: a fake `stream` records the prompt it
// receives, so the context block and the sources list are observable without a network call.
//
// ASSUMED (the scope decision pins behaviour, not these names; flagged in the hand-off report):
//   createAskService({ provider, navigationTargets, gatherContext? })
// where `gatherContext: () => { text: string, sources: { name: string }[] }` is optional and
// omitted means "question only". The gatherer runs once per accepted request, and a thrown
// gatherer is an empty context, never a failed answer.
import { EventEmitter } from 'node:events'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAskService } from './ask-service'

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
const QUESTION = 'What changed today?'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

interface AskContext {
  text: string
  sources: { name: string }[]
}
type Ev = {
  type: string
  reason?: string
  text?: string
  sources?: { name: string }[]
  error?: { code: string; message: string }
}

class Sender extends EventEmitter {
  sent: Ev[] = []
  send = vi.fn((_channel: string, event: Ev) => {
    this.sent.push(event)
  })
  isDestroyed = () => false
}

const ends = (sender: Sender): Ev[] => sender.sent.filter((event) => event.type === 'end')
const endOf = (sender: Sender): Ev | undefined => ends(sender)[0]
const textOf = (sender: Sender): string =>
  sender.sent.flatMap((event) => (event.text ? [event.text] : [])).join('')

const workbookContext: AskContext = {
  text: 'r1 | Alpha after | 1250\nr2 | Beta after | 340',
  sources: [{ name: 'workbook.csv' }, { name: 'Renewal' }],
}

interface Harness {
  sender: Sender
  prompts: string[]
  service: ReturnType<typeof createAskService>
  start(n?: number, from?: Sender): Promise<unknown>
}

const make = ({
  gatherContext,
  parts,
}: {
  gatherContext?: (() => AskContext) | undefined
  parts?: ((prompt: string) => AsyncIterable<unknown>) | undefined
} = {}): Harness => {
  const sender = new Sender()
  const prompts: string[] = []
  const stream = vi.fn((prompt: string) => {
    prompts.push(prompt)
    if (parts) return parts(prompt)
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
  const start = (n = 1, from = sender) =>
    service.start({
      sender: from as never,
      senderUrl: APP_URL,
      payload: { requestId: id(n), question: QUESTION },
    })
  return { sender, prompts, service, start }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('ask service: gathered context becomes the answer sources', () => {
  it('a complete end carries the gathered names, in order, and nothing else', async () => {
    // pins: missing sources on a real answer
    const { sender, start } = make({ gatherContext: () => workbookContext })
    await start(1)
    await vi.advanceTimersByTimeAsync(60)

    expect(textOf(sender)).toBe('answer')
    expect(endOf(sender)?.reason).toBe('complete')
    expect(endOf(sender)?.sources).toEqual([{ name: 'workbook.csv' }, { name: 'Renewal' }])
    expect(JSON.stringify(endOf(sender)?.sources)).not.toMatch(/[/\\]/)
  })

  it('the prompt is the gathered block then the question, with no data-source path', async () => {
    // pins: a context reader that never reached the provider, or leaked a path
    const { prompts, start } = make({ gatherContext: () => workbookContext })
    await start(1)
    await vi.advanceTimersByTimeAsync(60)

    const prompt = prompts[0] ?? ''
    expect(prompt).toContain(workbookContext.text)
    expect(prompt).toContain(QUESTION)
    expect(prompt.trimEnd().endsWith(QUESTION)).toBe(true)
    expect(prompt.indexOf(workbookContext.text)).toBeLessThan(prompt.indexOf(QUESTION))
    expect(prompt).not.toMatch(/[/\\]Users[/\\]/)
  })

  it.each<[string, Harness]>([
    // pins: injecting a context seam must not disturb a question-only prompt
    ['an injected empty gatherer', make({ gatherContext: () => ({ text: '', sources: [] }) })],
    // pins: existing #39 callers that pass no gatherer still send today's exact prompt
    ['no gatherer at all', make()],
  ])('%s keeps the prompt byte-identical to the question', async (_name, harness) => {
    await harness.start(1)
    await vi.advanceTimersByTimeAsync(60)

    expect(harness.prompts).toEqual([QUESTION])
    expect(endOf(harness.sender)?.sources).toEqual([])
  })

  it('an error end carries no sources field at all', async () => {
    // pins: a failure claiming which sources were read
    const { sender, start } = make({
      gatherContext: () => workbookContext,
      parts: () =>
        (async function* () {
          yield { type: 'text', text: 'partial' }
          yield {
            type: 'error',
            error: { kind: 'network', message: 'The AI provider did not answer: reset' },
          }
        })(),
    })
    await start(1)
    await vi.advanceTimersByTimeAsync(60)

    expect(endOf(sender)?.reason).toBe('error')
    expect(endOf(sender)).not.toHaveProperty('sources')
  })

  it('a cancelled end carries no sources field at all', async () => {
    // pins: cancellation claiming a source list
    const { sender, service, start } = make({
      gatherContext: () => workbookContext,
      parts: () =>
        (async function* () {
          yield { type: 'text', text: 'partial' }
          await new Promise<never>(() => {})
        })(),
    })
    const settled = start(1)
    await vi.advanceTimersByTimeAsync(60)
    service.cancel({
      sender: sender as never,
      senderUrl: APP_URL,
      payload: { requestId: id(1) },
    })
    await settled

    expect(endOf(sender)?.reason).toBe('cancelled')
    expect(endOf(sender)).not.toHaveProperty('sources')
  })

  it('two interleaved requests keep their own gathered sources', async () => {
    // pins: cross-request context or source contamination
    const sender = new Sender()
    const other = new Sender()
    const contexts: AskContext[] = [
      { text: 'first context', sources: [{ name: 'workbook.csv' }] },
      { text: 'second context', sources: [{ name: 'Renewal' }] },
    ]
    const gatherContext = vi.fn(() => contexts.shift() ?? { text: '', sources: [] })
    const { service } = make({ gatherContext })
    const startFor = (target: Sender, n: number) =>
      service.start({
        sender: target as never,
        senderUrl: APP_URL,
        payload: { requestId: id(n), question: QUESTION },
      })

    await Promise.all([startFor(sender, 1), startFor(other, 2)])
    await vi.advanceTimersByTimeAsync(60)

    expect(endOf(sender)?.sources).toEqual([{ name: 'workbook.csv' }])
    expect(endOf(other)?.sources).toEqual([{ name: 'Renewal' }])
  })

  it('the context is gathered once per accepted request', async () => {
    // pins: a gatherer called per chunk or per event
    const gatherContext = vi.fn(() => workbookContext)
    const { sender, start } = make({ gatherContext })

    await start(1)
    await vi.advanceTimersByTimeAsync(60)
    expect(gatherContext).toHaveBeenCalledTimes(1)

    await start(2)
    await vi.advanceTimersByTimeAsync(60)
    expect(gatherContext).toHaveBeenCalledTimes(2)
    expect(ends(sender).map((event) => event.reason)).toEqual(['complete', 'complete'])
  })

  it('a gatherer that throws still completes the answer with no sources', async () => {
    // pins: a failed context read failing or hanging the ask
    const gatherContext = vi.fn(() => {
      throw new Error('context unavailable')
    })
    const { sender, prompts, start } = make({ gatherContext })

    await start(1)
    await vi.advanceTimersByTimeAsync(60)

    expect(endOf(sender)?.reason).toBe('complete')
    expect(endOf(sender)?.sources).toEqual([])
    expect(textOf(sender)).toBe('answer')
    expect(prompts).toEqual([QUESTION])
  })
})
