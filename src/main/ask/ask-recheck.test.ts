// @vitest-environment node
// Re-review probes for #39 fix round: service-owned deadlines, seam, byte counts, ledger write path.
import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createModelCallLedger } from '../model/model-call-ledger'
import { createModelClient } from '../model/model-client'
import { createAskService } from './ask-service'

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
type Ev = {
  type: string
  reason?: string
  text?: string
  error?: { code: string; message: string }
}
class Sender extends EventEmitter {
  sent: Ev[] = []
  send = vi.fn((_c: string, e: Ev) => {
    this.sent.push(e)
  })
  isDestroyed = () => false
  ends = () => this.sent.filter((e) => e.type === 'end')
}
const make = (stream: (...a: never[]) => AsyncIterable<unknown>) => {
  const sender = new Sender()
  const service = createAskService({
    provider: { chat: vi.fn(), stream } as never,
    navigationTargets: { appFileUrl: APP_URL, devServerUrl: undefined },
  })
  const start = (n: number) =>
    service.start({
      sender: sender as never,
      senderUrl: APP_URL,
      payload: { requestId: id(n), question: 'q' },
    })
  return { sender, service, start }
}
const never = () => ({
  [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }),
})

describe('service-owned deadlines (re-review)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('aborts the provider signal with reason "timeout" and ends with MODEL_TIMEOUT', async () => {
    let signal: AbortSignal | undefined
    const { sender, start } = make(((_q: string, s: AbortSignal) => {
      signal = s
      return never()
    }) as never)
    void start(1)
    await vi.advanceTimersByTimeAsync(15_001)
    expect(signal?.aborted).toBe(true)
    expect(signal?.reason).toBe('timeout')
    expect(sender.ends()).toHaveLength(1)
    expect(sender.ends()[0]?.error?.code).toBe('MODEL_TIMEOUT')
  })

  it('idle and overall messages differ; overall fires even with steady parts', async () => {
    const idle = make((() => never()) as never)
    void idle.start(1)
    await vi.advanceTimersByTimeAsync(15_001)
    const chatty = make(async function* () {
      for (;;) {
        yield { type: 'text', text: 'x' }
        await new Promise((r) => setTimeout(r, 5_000))
      }
    } as never)
    void chatty.start(1)
    await vi.advanceTimersByTimeAsync(121_000)
    const a = idle.sender.ends()[0]?.error?.message
    const b = chatty.sender.ends().at(-1)?.error?.message
    // The overall limit has its own code; the idle one stays the model timeout.
    expect(idle.sender.ends()[0]?.error?.code).toBe('MODEL_TIMEOUT')
    expect(chatty.sender.ends()[0]?.error?.code).toBe('ASK_OVERALL_TIMEOUT')
    expect(a).toMatch(/15 seconds/)
    expect(b).toMatch(/120-second/)
    expect(a).not.toEqual(b)
  })

  it('a hung provider that ignores abort does not block the FIFO queue; next job completes', async () => {
    let calls = 0
    const { sender, start } = make((() => {
      calls++
      if (calls === 1) return never() // ignores signal entirely
      return (async function* () {
        yield { type: 'text', text: 'ok' }
        yield { type: 'complete' }
      })()
    }) as never)
    const first = start(1)
    const second = start(2)
    await vi.advanceTimersByTimeAsync(15_001)
    await vi.advanceTimersByTimeAsync(100)
    await expect(first).resolves.toMatchObject({ ok: true })
    await expect(second).resolves.toMatchObject({ ok: true })
    expect(sender.ends().map((e) => e.reason)).toEqual(['error', 'complete'])
  })

  it('every timer is cleared in end(): no pending timers after complete / error / cancel', async () => {
    const ok = make(async function* () {
      yield { type: 'text', text: 'a' }
      yield { type: 'complete' }
    } as never)
    await ok.start(1)
    await vi.advanceTimersByTimeAsync(100)
    expect(vi.getTimerCount()).toBe(0)
    const err = make(async function* () {
      yield { type: 'error', error: { kind: 'network', message: 'x' } }
    } as never)
    await err.start(1)
    expect(vi.getTimerCount()).toBe(0)
    const c = make((() => never()) as never)
    void c.start(1)
    await vi.advanceTimersByTimeAsync(10)
    c.service.cancel({
      sender: c.sender as never,
      senderUrl: APP_URL,
      payload: { requestId: id(1) },
    })
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(130_000)
    expect(c.sender.ends()).toHaveLength(1)
  })

  it('seam: a 2-arg stream(question, signal) provider still works', async () => {
    const { sender, start } = make(((_q: string, _s: AbortSignal) =>
      (async function* () {
        yield { type: 'text', text: 'hi' }
        yield { type: 'complete' }
      })()) as never)
    await start(1)
    await vi.advanceTimersByTimeAsync(100)
    expect(sender.ends()[0]?.reason).toBe('complete')
  })

  it('seam: raw-byte activity (no parts) keeps idle alive; silence trips it 15 s later', async () => {
    const { sender, start } = make(((_q: string, _s: AbortSignal, activity: () => void) => ({
      [Symbol.asyncIterator]: () => {
        const t = setInterval(activity, 10_000)
        void t
        return { next: () => new Promise<never>(() => {}) }
      },
    })) as never)
    // the interval above never stops, so emulate bounded keepalive with a dedicated provider:
    void start
    const bounded = make(((_q: string, _s: AbortSignal, activity: () => void) => ({
      [Symbol.asyncIterator]: () => {
        let n = 0
        const t = setInterval(() => {
          if (++n <= 6) activity()
          else clearInterval(t)
        }, 10_000)
        return { next: () => new Promise<never>(() => {}) }
      },
    })) as never)
    void bounded.start(1)
    await vi.advanceTimersByTimeAsync(60_000) // pings at 10..60s
    expect(bounded.sender.ends()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(14_000) // 74s: <15s of silence
    expect(bounded.sender.ends()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(2_000) // 76s: >15s silence since 60s
    expect(bounded.sender.ends()[0]?.error?.code).toBe('MODEL_TIMEOUT')
    expect(sender.sent).toHaveLength(0)
  })

  it('seam (real client): SSE keepalive-only bytes do not trip idle; then silence does', async () => {
    const fetchFn = vi.fn(async (_u: unknown, init?: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          let n = 0
          const t = setInterval(() => {
            if (++n <= 6) c.enqueue(new TextEncoder().encode(': ping\n\n'))
          }, 10_000)
          init?.signal?.addEventListener('abort', () => {
            clearInterval(t)
            c.error(new DOMException('aborted', 'AbortError'))
          })
        },
      })
      return new Response(body)
    })
    const model = createModelClient({
      readConfig: () => ({ baseUrl: 'https://llm.example/v1', model: 'm', apiKey: 'k' }),
      fetch: fetchFn as unknown as typeof fetch,
      timeoutMs: 30_000,
    })
    const { sender, start } = make(((q: string, s: AbortSignal, a: () => void) =>
      model.stream(q, s, a)) as never)
    void start(1)
    await vi.advanceTimersByTimeAsync(70_000)
    expect(sender.ends()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(sender.ends()[0]?.error?.code).toBe('MODEL_TIMEOUT')
  })
})

describe('ledger via real service + client (re-review)', () => {
  let dir: string
  let db: DatabaseHandle
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ask-recheck-'))
    db = openDatabase(dir)
  })
  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const rows = () =>
    db.sqlite.prepare('SELECT * FROM model_calls').all() as Record<string, unknown>[]
  const sse = (text: string) =>
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n` +
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`
  const cfg = {
    baseUrl: 'https://u:pw@llm.example/t/TOKENPATH/v1?k=QSECRET#FSECRET',
    model: 'm',
    apiKey: 'sk-live-SECRETKEY',
  }

  it('a completed ask has non-null byte counts, origin-only endpoint, no secrets in db files', async () => {
    const fetchFn = vi.fn(async () => new Response(sse('héllo🙂ANSWERTEXT')))
    const model = createModelClient({
      readConfig: () => cfg,
      fetch: fetchFn as unknown as typeof fetch,
      timeoutMs: 1000,
      ledger: createModelCallLedger(db),
    })
    const { sender, start } = make(((q: string, s: AbortSignal, a: () => void) =>
      model.stream(q, s, a)) as never)
    await start(1)
    expect(sender.ends()[0]?.reason).toBe('complete')
    const [r] = rows()
    expect(rows()).toHaveLength(1)
    expect(r).toMatchObject({
      outcome: 'complete',
      endpoint: 'https://llm.example',
      purpose: 'ask',
    })
    expect(r?.request_bytes).toEqual(expect.any(Number))
    expect(r?.response_bytes).toBe(Buffer.byteLength('héllo🙂ANSWERTEXT'))
    expect(Number(r?.request_bytes)).toBeGreaterThan(0)
    // The answer text is kept now; only the key and URL secrets must never reach the files.
    expect(r?.response_text).toBe('héllo🙂ANSWERTEXT')
    db.sqlite.pragma('wal_checkpoint(TRUNCATE)')
    for (const f of readdirSync(dir)) {
      const text = readFileSync(join(dir, f)).toString('latin1')
      for (const s of ['sk-live-SECRETKEY', 'TOKENPATH', 'QSECRET', 'FSECRET'])
        expect(text).not.toContain(s)
    }
  })

  it('failed insert fails the ask closed: no egress, ask ends in error', async () => {
    const ledger = createModelCallLedger(db)
    db.sqlite.exec('DROP TABLE model_calls')
    const fetchFn = vi.fn(async () => new Response(sse('x')))
    const model = createModelClient({
      readConfig: () => cfg,
      fetch: fetchFn as unknown as typeof fetch,
      timeoutMs: 1000,
      ledger,
    })
    const { sender, start } = make(((q: string, s: AbortSignal, a: () => void) =>
      model.stream(q, s, a)) as never)
    await start(1)
    expect(fetchFn).not.toHaveBeenCalled()
    expect(sender.ends()[0]?.reason).toBe('error')
  })
})
