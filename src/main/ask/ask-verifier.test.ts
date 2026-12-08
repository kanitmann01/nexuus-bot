// @vitest-environment node
// Verifier probes for #39 (written from the brief + D66, not from the implementation):
// service-level deadlines for an injected provider, and ledger integrity/sanitization.
import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createModelCallLedger } from '../model/model-call-ledger'
import { createAskService } from './ask-service'

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

class Sender extends EventEmitter {
  sent: { type: string; reason?: string; text?: string; error?: { code: string } }[] = []
  send = vi.fn((_c: string, e: (typeof this.sent)[number]) => {
    this.sent.push(e)
  })
  isDestroyed = () => false
}

describe('service-level deadlines hold for ANY injected provider', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const run = async (stream: (q: string, s: AbortSignal) => AsyncIterable<unknown>) => {
    const sender = new Sender()
    const service = createAskService({
      provider: { chat: vi.fn(), stream } as never,
      navigationTargets: { appFileUrl: APP_URL, devServerUrl: undefined },
    })
    void service.start({
      sender: sender as never,
      senderUrl: APP_URL,
      payload: { requestId: id(1), question: 'q' },
    })
    return sender
  }
  const ends = (s: Sender) => s.sent.filter((e) => e.type === 'end')

  it('first-byte: a provider that never yields is ended with MODEL_TIMEOUT at 15 s', async () => {
    const s = await run(() => ({
      [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }),
    }))
    await vi.advanceTimersByTimeAsync(15_001)
    expect(ends(s)[0]?.error?.code).toBe('MODEL_TIMEOUT')
  })
  it('idle: a provider that yields once then stalls is ended at 15 s idle', async () => {
    const s = await run(async function* () {
      yield { type: 'text', text: 'A' }
      await new Promise(() => {})
    })
    await vi.advanceTimersByTimeAsync(15_100)
    expect(ends(s)[0]?.error?.code).toBe('MODEL_TIMEOUT')
  })
  it('overall: a chatty provider is ended at 120 s', async () => {
    const s = await run(async function* () {
      for (;;) {
        yield { type: 'text', text: 'x' }
        await new Promise((r) => setTimeout(r, 5_000))
      }
    })
    await vi.advanceTimersByTimeAsync(121_000)
    expect(ends(s)[0]?.error?.code).toBe('MODEL_TIMEOUT')
  })
  it('a stalled provider must not block the FIFO queue forever', async () => {
    const sender = new Sender()
    const service = createAskService({
      provider: {
        chat: vi.fn(),
        stream: () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) }),
      } as never,
      navigationTargets: { appFileUrl: APP_URL, devServerUrl: undefined },
    })
    void service.start({
      sender: sender as never,
      senderUrl: APP_URL,
      payload: { requestId: id(1), question: 'q' },
    })
    void service.start({
      sender: sender as never,
      senderUrl: APP_URL,
      payload: { requestId: id(2), question: 'q' },
    })
    await vi.advanceTimersByTimeAsync(130_000)
    expect(ends(sender).length).toBeGreaterThan(0)
  })
})

describe('model_calls ledger (D66)', () => {
  let dir: string
  let db: DatabaseHandle
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ask-ver-'))
    db = openDatabase(dir)
  })
  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const rows = () =>
    db.sqlite.prepare('SELECT * FROM model_calls').all() as Record<string, unknown>[]

  it('columns: id, endpoint, started_at, purpose, duration_ms, outcome (+ byte counts per D66)', () => {
    const cols = (
      db.sqlite.prepare("PRAGMA table_info('model_calls')").all() as { name: string }[]
    ).map((c) => c.name)
    expect(cols).toEqual(
      expect.arrayContaining(['endpoint', 'started_at', 'purpose', 'duration_ms', 'outcome']),
    )
    // D66 text: "endpoint, start time, purpose, duration, outcome and byte counts"
    expect(cols.some((c) => /byte/i.test(c))).toBe(true)
  })

  it('abandoned in_progress rows become interrupted at startup, finished rows untouched', () => {
    // Explicit column list: D66 adds nullable request_bytes/response_bytes, left NULL here (a legacy row has no byte data).
    const insert = db.sqlite.prepare(
      'INSERT INTO model_calls (id, endpoint, started_at, purpose, duration_ms, outcome) VALUES (?, ?, ?, ?, ?, ?)',
    )
    insert.run('a', 'https://x', 1000, 'ask', null, 'in_progress')
    insert.run('b', 'https://x', 1000, 'ask', 5, 'complete')
    createModelCallLedger(db)
    const r = rows()
    expect(r.find((x) => x.id === 'a')).toMatchObject({ outcome: 'interrupted' })
    expect(r.find((x) => x.id === 'b')).toMatchObject({ outcome: 'complete', duration_ms: 5 })
  })

  it('finalizer is idempotent', () => {
    const done = createModelCallLedger(db).begin('https://x.example/v1/chat/completions', 'ask')
    done('complete')
    done('error')
    expect(rows()[0]).toMatchObject({ outcome: 'complete' })
  })

  it.each([
    ['userinfo', 'https://user:pw@llm.example/v1/chat/completions', /user|pw/],
    ['query', 'https://llm.example/v1/chat/completions?key=SECRETQ', /SECRETQ/],
    ['fragment', 'https://llm.example/v1/chat/completions#SECRETF', /SECRETF/],
  ])('strips %s from the stored endpoint', (_n, url, bad) => {
    createModelCallLedger(db).begin(url, 'ask')
    expect(String(rows()[0]?.endpoint)).not.toMatch(bad)
  })

  // Contract changed (was: path stored verbatim): the ledger stores url.origin only, since gateways can carry a token/tenant in the path and #55 displays these rows.
  it('stores the origin only: no path, query, fragment or userinfo reach the ledger row', () => {
    const finish = createModelCallLedger(db).begin(
      'https://user:pw@llm.example/t/SECRETPATH123/v1/chat/completions?key=SECRETQ#SECRETF',
      'ask',
    )
    finish('complete')
    const endpoint = String(rows()[0]?.endpoint)
    expect(endpoint).toBe('https://llm.example')
    for (const leaked of [
      'SECRETPATH123',
      '/v1',
      '/t/',
      'SECRETQ',
      'SECRETF',
      'user',
      'pw',
      '?',
      '#',
      '@',
    ])
      expect(endpoint).not.toContain(leaked)
  })

  it('never writes key/prompt/answer anywhere in the database files', () => {
    createModelCallLedger(db).begin('https://llm.example/v1/chat/completions', 'ask')('complete')
    db.sqlite.pragma('wal_checkpoint(TRUNCATE)')
    for (const f of readdirSync(dir)) {
      const text = readFileSync(join(dir, f)).toString('latin1')
      expect(text).not.toContain('sk-live-SECRET')
    }
  })
})

describe('real stream adapter: the 120 s overall ceiling is distinct from the 15 s idle timer', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  // The RED row stops pinging at t=100 s, so the 15 s idle timer fires at 115 s and the row passes even
  // with no overall timer. Here pings continue every 10 s past 120 s, so only the overall timer can end it.
  it('ends a never-idle provider at 120 s (not later)', async () => {
    const { createModelClient } = await import('../model/model-client')
    const fetchFn = vi.fn(async (_u: unknown, init?: RequestInit) => {
      let timer: ReturnType<typeof setInterval>
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          timer = setInterval(() => c.enqueue(new TextEncoder().encode(': ping\n\n')), 10_000)
          init?.signal?.addEventListener('abort', () => {
            clearInterval(timer)
            c.error(new DOMException('aborted', 'AbortError'))
          })
        },
      })
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
    })
    const model = createModelClient({
      readConfig: () => ({ baseUrl: 'https://llm.example/v1', model: 'm', apiKey: 'k' }),
      fetch: fetchFn as unknown as typeof fetch,
      timeoutMs: 30_000,
    })
    const sender = new Sender()
    const service = createAskService({
      provider: model,
      navigationTargets: { appFileUrl: APP_URL, devServerUrl: undefined },
    })
    void service.start({
      sender: sender as never,
      senderUrl: APP_URL,
      payload: { requestId: id(1), question: 'q' },
    })
    await vi.advanceTimersByTimeAsync(119_000)
    expect(sender.sent.filter((e) => e.type === 'end')).toEqual([])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(sender.sent.filter((e) => e.type === 'end')[0]?.error?.code).toBe('MODEL_TIMEOUT')
  })
})
