import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAskService } from './src/main/ask/ask-service'
import { createStoreReader, type StoreReader } from './src/main/ask/store-reads'
import { type DatabaseHandle, openDatabase } from './src/main/database/database'
import { inboxItems } from './src/main/database/schema'
import { createMemoryGate } from './src/main/memory/memory-gate'
import { AskView, createConversationStore } from './src/renderer/src/ask-view'
import {
  type AskCancelRequest,
  type AskEvent,
  type AskRequest,
  askEventSchema,
} from './src/shared/ask'
import { IPC_CHANNELS } from './src/shared/ipc-channels'

const url = 'file:///app/out/renderer/index.html'
const question = 'What is the newest local item?'
const item = 'Draft budget notes'
const answerText = 'The newest local item is Draft budget notes.'
const refusedText = 'The local source could not be read in time.'
const tool = ['```nexuus-tool', '{"tool":"read-store","read":{"store":"inbox"}}', '```'].join('\n')
const transportError = 'The main process did not respond.'
const now = 1_797_500_000_000
const elapsed = () => Date.now() - now
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const listeners = new Set<(event: AskEvent) => void>()
const opened: { db: DatabaseHandle; directory: string }[] = []
let fetchSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('Only synthetic SQLite and the scripted model are permitted')
  })
})

afterEach(() => {
  cleanup()
  listeners.clear()
  expect(fetchSpy).not.toHaveBeenCalled()
  fetchSpy.mockRestore()
  vi.clearAllTimers()
  vi.useRealTimers()
  for (const { db, directory } of opened.splice(0)) {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

type Schedule =
  | { readMs: number; continuationMs?: number; hang?: boolean }
  | { activity: readonly number[]; continuationMs?: number }

function scenario(schedule: Schedule, deliverBefore = Infinity) {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-ask-progress-'))
  const db = openDatabase(directory)
  opened.push({ db, directory })
  db.orm
    .insert(inboxItems)
    .values({
      id: 'fixture-ask-progress',
      title: item,
      body: 'Synthetic notes.',
      source: 'fixture',
      receivedAt: new Date(now),
      read: false,
    })
    .run()
  const localRead = createStoreReader({ database: db, dataSourcePath: () => directory, env: {} })
  const events: { at: number; event: AskEvent }[] = []
  const reader: StoreReader = async (read, signal) => {
    if (!('readMs' in schedule)) throw new Error('Unexpected tool call')
    if (schedule.hang) return new Promise(() => {})
    await wait(schedule.readMs)
    return localRead(read, signal)
  }
  let onDestroyed = () => {}
  const sender = {
    on(event: 'destroyed' | 'did-start-navigation', callback: () => void) {
      if (event === 'destroyed') onDestroyed = callback
    },
    send(channel: string, payload: unknown) {
      if (channel !== IPC_CHANNELS.askEvent) return
      const event = askEventSchema.parse(payload)
      events.push({ at: elapsed(), event })
      if (elapsed() < deliverBefore) for (const listener of [...listeners]) listener(event)
    },
    isDestroyed: () => false,
  }
  let rounds = 0
  const service = createAskService({
    navigationTargets: { appFileUrl: url, devServerUrl: undefined },
    database: db,
    memory: createMemoryGate({ database: db }),
    readStore: reader,
    provider: {
      async chat() {
        throw new Error('Unexpected chat call')
      },
      async *stream(prompt, _signal, onActivity) {
        if ('activity' in schedule) {
          for (const after of schedule.activity) {
            await wait(after)
            onActivity?.()
          }
          await wait(4_000)
          yield { type: 'text', text: answerText }
        } else if (++rounds === 1) {
          await wait(12_000)
          yield { type: 'text', text: tool }
        } else {
          const refused = schedule.readMs >= 30_000
          const expected = refused ? 'The store read took too long.' : item
          if (!prompt.includes(expected)) throw new Error('Unexpected result from main-owned read')
          if (schedule.continuationMs) await wait(schedule.continuationMs)
          yield { type: 'text', text: refused ? refusedText : answerText }
        }
        yield { type: 'complete' }
      },
    },
  })
  const start = (payload: AskRequest) => service.start({ sender, senderUrl: url, payload })
  const cancels: number[] = []
  const cancel = async (payload: AskCancelRequest) => {
    cancels.push(elapsed())
    return service.cancel({ sender, senderUrl: url, payload })
  }
  return {
    events,
    cancels,
    start,
    cancel,
    lock: service.cancelAll,
    discard: () => onDestroyed(),
  }
}

function mount(
  start: (request: AskRequest) => Promise<unknown>,
  cancel: (request: AskCancelRequest) => Promise<unknown>,
) {
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      startAsk: start,
      cancelAsk: cancel,
      onAskEvent: (listener: (event: AskEvent) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
  })
  const store = createConversationStore()
  render(createElement(AskView, { store }))
  act(() => store.submit(question))
  return store
}

function visible() {
  const answer = document.querySelector('[data-answer-state]')
  return { state: answer?.getAttribute('data-answer-state'), text: answer?.textContent ?? '' }
}

const fixedId = '00000000-0000-4000-8000-000000000001'
const reads = [17_999, 18_000, 27_000, 29_999, 30_000, 30_001].flatMap((readMs) =>
  [0, 14_999].map((continuationMs) => ({ readMs, continuationMs })),
)

describe('historical source replay', () => {
  it.each(reads)(
    'completes read $readMs and next round $continuationMs without fake transport failure',
    async ({ readMs, continuationMs }) => {
      const run = scenario({ readMs, continuationMs })
      mount(run.start, run.cancel)
      const finishAt = 12_000 + Math.min(readMs, 30_000) + continuationMs
      await advance(finishAt + 1)
      expect({
        state: visible().state,
        cancelled: run.cancels,
        finish: run.events.filter(({ event }) => event.type === 'end').map(({ at }) => at),
      }).toEqual({
        state: 'complete',
        cancelled: [],
        finish: [finishAt],
      })
      expect(visible().text).toContain(readMs >= 30_000 ? refusedText : answerText)
    },
  )

  it('keeps a healthy provider with near-limit gaps and no visible text', async () => {
    const run = scenario({ activity: [9_999, 14_999, 9_999, 14_999] })
    mount(run.start, run.cancel)
    await advance(30_000)
    const whileQuiet = visible()
    await advance(24_000)
    expect(whileQuiet).toEqual({ state: 'streaming', text: 'Cancel' })
    expect(visible().state).toBe('complete')
    expect(visible().text).toContain(answerText)
    expect(run.cancels).toEqual([])
  })

  it('does not extend the 120-second overall deadline for a silent but active provider', async () => {
    const run = scenario({ activity: Array.from({ length: 9 }, () => 14_999) })
    mount(run.start, run.cancel)
    await advance(139_000)
    const firstEnd = run.events.find(({ event }) => event.type === 'end')
    expect(firstEnd).toMatchObject({
      at: 120_000,
      event: { reason: 'error', error: { code: 'ASK_OVERALL_TIMEOUT' } },
    })
    expect(run.events.at(-1)).toEqual(firstEnd)
    expect(visible().text).toContain('120-second overall limit')
    expect(run.cancels).toEqual([])
  })

  it('main alone completes the same quiet tool schedule at 39 seconds', async () => {
    const run = scenario({ readMs: 27_000 })
    const pending = run.start({ requestId: fixedId, question })
    await advance(39_001)
    await pending
    expect(run.events).toContainEqual(
      expect.objectContaining({
        at: 39_000,
        event: expect.objectContaining({ type: 'chunk', text: answerText }),
      }),
    )
    expect(run.events.at(-1)?.event).toMatchObject({ type: 'end', reason: 'complete' })
  })

  it('bounds a genuinely disconnected bridge at 30 seconds', async () => {
    const cancels: number[] = []
    mount(
      () => new Promise(() => {}),
      async () => {
        cancels.push(elapsed())
      },
    )
    await advance(29_999)
    expect(visible().state).toBe('streaming')
    await advance(1)
    expect(visible()).toEqual({ state: 'failed', text: expect.stringContaining(transportError) })
    expect(cancels).toEqual([30_000])
  })
})

describe('progress lifetime and wire shape', () => {
  it('reports a bridge that disconnects after delivering real progress', async () => {
    const run = scenario({ activity: Array.from({ length: 8 }, () => 9_000) }, 21_000)
    mount(run.start, run.cancel)
    await advance(47_999)
    expect(visible().state).toBe('streaming')
    await advance(1)
    expect(visible().text).toContain(transportError)
    expect(run.cancels).toEqual([48_000])
  })

  it.each(['old request', 'out of order', 'valid'] as const)(
    'handles %s progress without showing an answer',
    async (kind) => {
      const cancels: number[] = []
      const active = mount(
        () => new Promise(() => {}),
        async () => {
          cancels.push(elapsed())
        },
      )
      const request = active.snapshot()[0]?.id
      if (!request) throw new Error('Missing rendered request')
      await advance(20_000)
      await act(async () => {
        const event = {
          requestId: kind === 'old request' ? fixedId : request,
          seq: kind === 'out of order' ? 1 : 0,
          type: 'progress',
        } as const
        for (const listener of [...listeners]) listener(event)
      })
      expect(active.snapshot()[0]?.text).toBe('')
      if (kind === 'valid') {
        expect(visible().state).toBe('streaming')
        await act(async () => {
          for (const listener of [...listeners]) {
            listener({ requestId: request, seq: 1, type: 'end', reason: 'complete', sources: [] })
          }
        })
        expect(listeners.size).toBe(0)
        await advance(31_000)
        expect(visible().state).toBe('complete')
        expect(cancels).toEqual([])
      } else {
        await advance(10_000)
        expect(visible().state).toBe('failed')
        expect(cancels).toEqual([kind === 'out of order' ? 20_000 : 30_000])
      }
    },
  )

  it.each(['cancel', 'discard', 'lock'] as const)(
    'stops the pending tool pulse on %s',
    async (stop) => {
      const run = scenario({ readMs: 27_000, hang: true })
      const pending = run.start({ requestId: fixedId, question })
      await advance(20_000)
      expect(run.events).toEqual([
        { at: 12_000, event: { requestId: fixedId, seq: 0, type: 'progress' } },
      ])
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      if (stop === 'cancel') await run.cancel({ requestId: fixedId })
      else if (stop === 'discard') run.discard()
      else run.lock()
      await pending
      expect(vi.getTimerCount()).toBe(0)
      await advance(120_000)
      expect(run.events.filter(({ event }) => event.type === 'progress')).toHaveLength(1)
    },
  )
})
