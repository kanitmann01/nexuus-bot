// @vitest-environment node
// RED tests for #39 (spec-39-interfaces.md "Provider seam and framing"): the SSE reader behind
// `ModelClient.stream(question, signal)`. Assumed shape (the spec pins AskProvider, not where it
// lives): the existing client gains `stream`, yielding {type:'text'|'complete'|'error'} parts.
import { describe, expect, it, vi } from 'vitest'
import { createModelClient, type ModelConfig } from './model-client'

const config: ModelConfig = { baseUrl: 'https://llm.example/v1', model: 'm', apiKey: 'sk-test' }
const enc = new TextEncoder()

type Part =
  | { type: 'text'; text: string }
  | { type: 'complete' }
  | { type: 'error'; error: { kind: string; message: string } }

const frame = (choice: object) => `data: ${JSON.stringify({ choices: [choice] })}\n\n`
const delta = (content: unknown, index = 0) => frame({ index, delta: { content } })
const finish = (reason: string) => frame({ index: 0, delta: {}, finish_reason: reason })
const DONE = 'data: [DONE]\n\n'
const crlf = (s: string) => s.replaceAll('\n', '\r\n')
const emoji = enc.encode(delta('🙂'))
const cut = emoji.indexOf(0xf0) + 2 // inside the 4-byte character

const sse = (chunks: readonly (string | Uint8Array)[], status = 200) =>
  new Response(
    status === 200
      ? new ReadableStream<Uint8Array>({
          start(c) {
            for (const x of chunks) c.enqueue(typeof x === 'string' ? enc.encode(x) : x)
            c.close()
          },
        })
      : 'nope',
    { status, headers: { 'Content-Type': 'text/event-stream' } },
  )

/** Drains one stream; a throw is recorded as its own part so a bug cannot pass as "complete". */
const run = async (
  respond: () => Response | Promise<Response>,
  overrides: Partial<ModelConfig> = {},
) => {
  const client = createModelClient({
    readConfig: () => ({ ...config, ...overrides }),
    fetch: async () => respond(),
    timeoutMs: 1000,
  })
  const parts: Part[] = []
  try {
    for await (const p of client.stream('q', new AbortController().signal)) parts.push(p as Part)
  } catch {
    parts.push({ type: 'threw' } as never)
  }
  const last = parts.at(-1)
  const terminal = last?.type === 'text' ? undefined : last
  return {
    text: parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join(''),
    terminal,
    terminals: parts.filter((p) => p.type !== 'text').length,
  }
}

const TRUNCATED = 'The answer was truncated.'
const invalid = { type: 'error', error: expect.objectContaining({ kind: 'invalid-response' }) }

describe('SSE framing: stream(question, signal)', () => {
  it.each<[string, (string | Uint8Array)[], string, unknown]>([
    // boundary corruption: an event split mid-JSON across network chunks
    [
      'event split across two chunks',
      [`data: {"choices":[{"index":0,"delta":{"content":"Hel`, `lo"}}]}\n\n`, finish('stop'), DONE],
      'Hello',
      { type: 'complete' },
    ],
    // boundary corruption: a UTF-8 character split across two byte chunks
    [
      'multi-byte character split across byte chunks',
      [emoji.slice(0, cut), emoji.slice(cut), finish('stop'), DONE],
      '🙂',
      { type: 'complete' },
    ],
    // CRLF framing swallowed the whole answer
    [
      'CRLF line endings',
      [crlf(delta('A')), crlf(delta('B')), crlf(finish('stop')), crlf(DONE)],
      'AB',
      { type: 'complete' },
    ],
    // multi-line data: fields must be joined, not parsed line by line
    [
      'multi-line data: field',
      [
        `data: {"choices":[{"index":0,\ndata: "delta":{"content":"Hi"}}]}\n\n`,
        finish('stop'),
        DONE,
      ],
      'Hi',
      { type: 'complete' },
    ],
    // empty/role-only deltas must not produce text or break the stream
    [
      'empty and role-only deltas',
      [
        frame({ index: 0, delta: { role: 'assistant' } }),
        delta(''),
        delta('A'),
        finish('stop'),
        DONE,
      ],
      'A',
      { type: 'complete' },
    ],
    // comments are keep-alives, not data
    [
      'keep-alive comment',
      [': keep-alive\n\n', delta('A'), ': ping\r\n\r\n', finish('stop'), DONE],
      'A',
      { type: 'complete' },
    ],
    // only choice 0 is the answer
    [
      'other choice index ignored',
      [delta('X', 1), delta('A'), finish('stop'), DONE],
      'A',
      { type: 'complete' },
    ],
    // complete only on [DONE] after a normal stop, never on EOF
    ['EOF before [DONE]', [delta('A'), finish('stop')], 'A', invalid],
    ['EOF with no frames at all', [], '', invalid],
    // a [DONE] without a normal stop is not a success marker
    ['[DONE] without finish_reason', [delta('A'), DONE], 'A', invalid],
    // malformed data is a sanitized invalid-response, prior text kept
    ['malformed JSON', [delta('A'), 'data: {not json\n\n', delta('B')], 'A', invalid],
    ['non-string content', [delta('A'), delta(42)], 'A', invalid],
    // truncation shown as incomplete, never complete
    [
      'finish_reason length',
      [delta('A'), finish('length'), DONE],
      'A',
      { type: 'error', error: { kind: 'invalid-response', message: TRUNCATED } },
    ],
    [
      'finish_reason content_filter (any non-stop)',
      [delta('A'), finish('content_filter'), DONE],
      'A',
      { type: 'error', error: { kind: 'invalid-response', message: TRUNCATED } },
    ],
  ])('%s', async (_name, chunks, text, terminal) => {
    const out = await run(() => sse(chunks))
    expect(out).toEqual({ text, terminal, terminals: 1 })
  })

  // an in-stream provider error object must become a typed error without leaking the raw body
  it('provider error object inside the stream', async () => {
    const raw = 'RAW-PROVIDER-DETAIL'
    const out = await run(() =>
      sse([
        delta('A'),
        `data: ${JSON.stringify({ error: { message: raw, type: 'server_error' } })}\n\n`,
      ]),
    )
    expect(out.text).toBe('A')
    expect(out.terminals).toBe(1)
    expect(out.terminal).toMatchObject({ type: 'error' })
    expect(JSON.stringify(out.terminal)).not.toContain(raw)
    const kind = out.terminal?.type === 'error' ? out.terminal.error.kind : undefined
    expect(['provider-error', 'invalid-response']).toContain(kind)
  })

  // pre-stream failures keep the existing typed kinds and never open a stream
  it.each<[string, () => Response, Partial<ModelConfig>, string]>([
    ['HTTP 401', () => sse([], 401), {}, 'unauthorized'],
    ['HTTP 403', () => sse([], 403), {}, 'unauthorized'],
    ['HTTP 429', () => sse([], 429), {}, 'rate-limited'],
    ['HTTP 500', () => sse([], 500), {}, 'provider-error'],
    ['HTTP 302 (manual redirect)', () => sse([], 302), {}, 'invalid-response'],
    [
      'no key saved',
      () => sse([delta('A'), finish('stop'), DONE]),
      { apiKey: null },
      'not-configured',
    ],
  ])('error before the first byte: %s', async (_n, respond, overrides, kind) => {
    const out = await run(respond, overrides)
    expect(out).toEqual({
      text: '',
      terminal: { type: 'error', error: expect.objectContaining({ kind }) },
      terminals: 1,
    })
  })

  const httpFailure = (status: number, body = '', headers: Record<string, string> = {}): Response =>
    new Response(body, {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    })

  it.each<[string, () => Response, Partial<ModelConfig>, string, string]>([
    [
      'HTTP 404 for an unknown model names the model',
      () =>
        httpFailure(
          404,
          JSON.stringify({
            error: {
              message: "The model 'm' does not exist",
              param: 'model',
              code: 'model_not_found',
            },
          }),
        ),
      {},
      'invalid-response',
      'm',
    ],
    [
      'HTTP 400 for an unknown model names the model',
      () =>
        httpFailure(
          400,
          JSON.stringify({ error: { message: 'unknown model: m', type: 'invalid_request_error' } }),
        ),
      {},
      'invalid-response',
      'm',
    ],
    [
      'HTTP 404 without a model signal keeps the base-URL guidance',
      () => httpFailure(404, 'not found'),
      {},
      'invalid-response',
      'base URL',
    ],
    [
      'HTTP 429 with Retry-After surfaces the wait',
      () => httpFailure(429, '', { 'Retry-After': '12' }),
      {},
      'rate-limited',
      '12 seconds',
    ],
    [
      'HTTP 429 quota exhaustion explains quota',
      () =>
        httpFailure(
          429,
          JSON.stringify({
            error: { message: 'You exceeded your current quota', code: 'insufficient_quota' },
          }),
        ),
      {},
      'rate-limited',
      'quota',
    ],
    [
      'HTTP 404 names the silently defaulted model',
      () =>
        httpFailure(
          404,
          JSON.stringify({ error: { message: "The model '' does not exist", param: 'model' } }),
        ),
      { model: '' },
      'invalid-response',
      'gpt-4o-mini',
    ],
  ])('error before the first byte: %s', async (_n, respond, overrides, kind, detail) => {
    const out = await run(respond, overrides)
    expect(out.terminals).toBe(1)
    expect(out.terminal).toMatchObject({ type: 'error', error: { kind } })
    if (out.terminal?.type === 'error') expect(out.terminal.error.message).toContain(detail)
  })

  it('reports a network failure when the provider cannot be reached', async () => {
    const out = await run(() => Promise.reject(new TypeError('connection refused')))
    expect(out).toEqual({
      text: '',
      terminal: { type: 'error', error: expect.objectContaining({ kind: 'network' }) },
      terminals: 1,
    })
  })

  it('reports a timeout when the provider never answers', async () => {
    vi.useFakeTimers()
    try {
      const client = createModelClient({
        readConfig: () => config,
        fetch: (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
          }),
        timeoutMs: 1000,
      })
      const parts: Part[] = []
      const drain = (async () => {
        for await (const part of client.stream('q', new AbortController().signal))
          parts.push(part as Part)
      })()
      await vi.advanceTimersByTimeAsync(15_001)
      await drain
      expect(parts.at(-1)).toMatchObject({ type: 'error', error: { kind: 'timeout' } })
    } finally {
      vi.useRealTimers()
    }
  })

  it('posts the chat-completions body with stream:true, the key, manual redirect and the signal', async () => {
    const calls: [unknown, RequestInit | undefined][] = []
    const client = createModelClient({
      readConfig: () => config,
      fetch: async (u, init) => {
        calls.push([u, init])
        return sse([delta('A'), finish('stop'), DONE])
      },
      timeoutMs: 1000,
    })
    const signal = new AbortController().signal
    for await (const part of client.stream('hello', signal)) void part
    const [url, init] = calls[0] ?? []
    expect(url).toBe('https://llm.example/v1/chat/completions')
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: 'm',
      stream: true,
      messages: [{ role: 'user', content: 'hello' }],
    })
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer sk-test')
    expect(init?.redirect).toBe('manual')
    expect(init?.signal).toBeInstanceOf(AbortSignal)
  })
})
