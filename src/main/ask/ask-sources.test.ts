// @vitest-environment node
import { EventEmitter } from 'node:events'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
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
  return { prompts, start, ends }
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
it('never fails the answer when the gatherer throws', async () => {
  const gather = () => {
    throw new Error('unavailable')
  }
  const { prompts, start, ends } = make(gather)
  await start(1)
  expect(prompts).toEqual(['q'])
  expect(ends()[0]).toMatchObject({ reason: 'complete', sources: [] })
})
