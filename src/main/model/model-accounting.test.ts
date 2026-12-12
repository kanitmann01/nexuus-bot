// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createModelCallLedger, MAX_TEXT_BYTES } from './model-call-ledger'
import { createModelClient } from './model-client'

let dir: string
let db: DatabaseHandle
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'model-accounting-'))
  db = openDatabase(dir)
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})
const row = () => db.sqlite.prepare('SELECT * FROM model_calls').get() as Record<string, unknown>
const config = {
  baseUrl: 'https://user:pw@example.test/secret-path?key=secret#fragment',
  model: 'm',
  apiKey: 'private-key',
}
const question = 'hé🙂 secret question'
const answer = '🙂é'
const delta = `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: answer } }] })}\n\n`
const ending = `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`

describe('model-call byte accounting', () => {
  it.each(['stream', 'chat'] as const)(
    'counts UTF-8 JSON request and answer text for %s',
    async (mode) => {
      let sentBody = ''
      const model = createModelClient({
        readConfig: () => config,
        ledger: createModelCallLedger(db),
        timeoutMs: 1000,
        fetch: async (_url, init) => {
          sentBody = String(init?.body)
          return mode === 'chat'
            ? new Response(JSON.stringify({ choices: [{ message: { content: answer } }] }))
            : new Response(delta + ending, { headers: { 'Content-Type': 'text/event-stream' } })
        },
      })
      const before = Date.now()
      if (mode === 'chat') await model.chat({ prompt: question })
      else for await (const part of model.stream(question, new AbortController().signal)) void part
      const after = Date.now()
      expect(row().started_at).toBeGreaterThanOrEqual(before)
      expect(row().started_at).toBeLessThanOrEqual(after)
      expect(row()).toMatchObject({
        endpoint: 'https://example.test',
        purpose: mode === 'chat' ? 'model_chat' : 'ask',
        outcome: 'complete',
        request_bytes: Buffer.byteLength(sentBody),
        response_bytes: Buffer.byteLength(answer),
      })
      // Text is kept now, so the guard is about credentials, not words in the prompt.
      const stored = JSON.stringify(row())
      expect(stored).not.toContain('private-key')
      expect(stored).not.toContain('user:pw')
      expect(stored).not.toContain('secret-path')
      expect(stored).not.toContain('key=secret')
      expect(stored).not.toContain('#fragment')
      // What the ledger keeps is exactly what crossed the wire and what came back.
      expect(row().request_text).toBe(sentBody)
      expect(row().response_text).toBe(answer)
    },
  )

  // pins: streamed answer text stops at the cap while the byte count keeps counting
  it('keeps streamed answer text to the cap and still counts every byte', async () => {
    const huge = '🙂'.repeat(MAX_TEXT_BYTES / 2)
    const model = createModelClient({
      readConfig: () => config,
      ledger: createModelCallLedger(db),
      timeoutMs: 1000,
      fetch: async () =>
        new Response(
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: huge } }] })}\n\n${ending}`,
          { headers: { 'Content-Type': 'text/event-stream' } },
        ),
    })
    for await (const part of model.stream(question, new AbortController().signal)) void part

    expect(row()).toMatchObject({
      outcome: 'complete',
      response_bytes: Buffer.byteLength(huge),
      response_truncated: 1,
    })
    expect(Buffer.byteLength(String(row().response_text))).toBe(MAX_TEXT_BYTES)
  })

  // pins: the OpenCode session header travels in headers only, never in the row
  it('never stores the OpenCode session header value', async () => {
    let session = ''
    const model = createModelClient({
      readConfig: () => ({
        baseUrl: 'https://opencode.ai/zen/go/v1',
        model: 'm',
        apiKey: 'sk-key',
      }),
      ledger: createModelCallLedger(db),
      timeoutMs: 1000,
      fetch: async (_url, init) => {
        const headers = (init?.headers ?? {}) as Record<string, string>
        session = headers['x-opencode-session'] ?? ''
        return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }))
      },
    })

    await model.chat({ prompt: question })

    expect(session).not.toBe('')
    expect(JSON.stringify(row())).not.toContain(session)
    expect(String(row().request_text)).not.toContain(session)
    expect(row()).toMatchObject({
      purpose: 'model_chat',
      outcome: 'complete',
      response_text: 'ok',
    })
  })

  // pins: a disabled connection records no row for a call that was never sent
  it('creates no ledger row when AI calls are disabled', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    const model = createModelClient({
      readConfig: () => ({ ...config, disabled: true }),
      ledger: createModelCallLedger(db),
      timeoutMs: 1000,
      fetch,
    })

    await expect(model.chat({ prompt: question })).resolves.toEqual({
      ok: false,
      error: { kind: 'not-configured', message: expect.any(String) },
    })
    expect(fetch).not.toHaveBeenCalled()
    expect(db.sqlite.prepare('SELECT count(*) AS n FROM model_calls').get()).toEqual({ n: 0 })
  })

  // pins: a flag never survives without the text it describes
  it('stores no truncated flag when a failed stream kept no answer', async () => {
    const huge = '🙂'.repeat(MAX_TEXT_BYTES / 2)
    const model = createModelClient({
      readConfig: () => config,
      ledger: createModelCallLedger(db),
      timeoutMs: 1000,
      fetch: async () =>
        new Response(
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: huge }, finish_reason: 'length' }] })}\n\n`,
          { headers: { 'Content-Type': 'text/event-stream' } },
        ),
    })
    const parts: unknown[] = []
    for await (const part of model.stream(question, new AbortController().signal)) parts.push(part)

    expect(parts.at(-1)).toMatchObject({ type: 'error' })
    expect(row()).toMatchObject({
      outcome: 'error',
      response_text: null,
      response_truncated: 0,
    })
  })

  it('returns a failure without egress when a one-shot ledger insert fails', async () => {
    const ledger = createModelCallLedger(db)
    db.sqlite.exec('DROP TABLE model_calls')
    const fetch = vi.fn<typeof globalThis.fetch>()
    const model = createModelClient({ readConfig: () => config, ledger, timeoutMs: 1000, fetch })

    await expect(model.chat({ prompt: question })).resolves.toEqual({
      ok: false,
      error: { kind: 'provider-error', message: expect.any(String) },
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('finalizes partial answer byte counts on cancellation', async () => {
    const signal = new AbortController()
    let sentBody = ''
    const model = createModelClient({
      readConfig: () => config,
      ledger: createModelCallLedger(db),
      timeoutMs: 1000,
      fetch: async (_url, init) => {
        sentBody = String(init?.body)
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(delta))
            },
          }),
        )
      },
    })
    const iterator = model.stream(question, signal.signal)[Symbol.asyncIterator]()
    expect((await iterator.next()).value).toEqual({ type: 'text', text: answer })
    signal.abort()
    await iterator.return?.()
    expect(row()).toMatchObject({
      outcome: 'cancelled',
      request_bytes: Buffer.byteLength(sentBody),
      response_bytes: Buffer.byteLength(answer),
    })
  })

  it.each([
    ['idle', 15_000, '15 seconds', false],
    ['overall', 120_000, '120-second', true],
  ] as const)('reports the %s deadline accurately', async (_name, ms, message, keepAlive) => {
    vi.useFakeTimers()
    try {
      const model = createModelClient({
        readConfig: () => config,
        ledger: createModelCallLedger(db),
        timeoutMs: 1000,
        fetch: async (_url, init) =>
          new Response(
            new ReadableStream({
              start(controller) {
                const timer = keepAlive
                  ? setInterval(
                      () => controller.enqueue(new TextEncoder().encode(': ping\n\n')),
                      10_000,
                    )
                  : undefined
                init?.signal?.addEventListener('abort', () => {
                  clearInterval(timer)
                  controller.error(new DOMException('aborted', 'AbortError'))
                })
              },
            }),
          ),
      })
      const parts: unknown[] = []
      const running = (async () => {
        for await (const part of model.stream(question, new AbortController().signal))
          parts.push(part)
      })()
      await vi.advanceTimersByTimeAsync(ms)
      await running
      expect(parts).toEqual([
        { type: 'error', error: { kind: 'timeout', message: expect.stringContaining(message) } },
      ])
      expect(row()).toMatchObject({ outcome: 'error', response_bytes: 0 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('records a timeout abort as an error with partial byte counts', async () => {
    const signal = new AbortController()
    const model = createModelClient({
      readConfig: () => config,
      ledger: createModelCallLedger(db),
      timeoutMs: 1000,
      fetch: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(delta))
            },
          }),
        ),
    })
    const iterator = model.stream(question, signal.signal)[Symbol.asyncIterator]()
    await iterator.next()
    signal.abort('timeout')
    await iterator.return?.()
    expect(row()).toMatchObject({ outcome: 'error', response_bytes: Buffer.byteLength(answer) })
  })
})
