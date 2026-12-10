// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { ModelErrorKind } from '../../shared/model'
import {
  createModelClient,
  DISABLED_MESSAGE,
  INVALID_ENDPOINT_MESSAGE,
  MISSING_KEY_MESSAGE,
  type ModelConfig,
  NO_ENDPOINT_MESSAGE,
  UNREADABLE_CONNECTION_MESSAGE,
} from './model-client'

const config = (overrides: Partial<ModelConfig> = {}): ModelConfig => ({
  baseUrl: 'https://llm.example/v1',
  model: 'gpt-4o-mini',
  apiKey: 'sk-test',
  ...overrides,
})

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const chatReply = { choices: [{ message: { content: 'Hello back' } }] }

const clientWith = (
  fetchImpl: typeof fetch,
  overrides: Partial<ModelConfig> = {},
  timeoutMs = 1000,
) => createModelClient({ readConfig: () => config(overrides), fetch: fetchImpl, timeoutMs })

describe('model client', () => {
  it('routes through the OpenCode Go gateway with its session header', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(chatReply))

    await clientWith(fetchMock, { baseUrl: 'https://opencode.ai/inference/go/v1' }).chat({
      prompt: 'Hello',
    })

    const [, init] = fetchMock.mock.calls[0] ?? []
    const headers = new Headers(init?.headers)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://opencode.ai/inference/go/v1/chat/completions',
    )
    expect(headers.get('Authorization')).toBe('Bearer sk-test')
    expect(headers.get('x-opencode-session')).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('sends no gateway header to an ordinary provider', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(chatReply))

    await clientWith(fetchMock).chat({ prompt: 'Hello' })

    const [, init] = fetchMock.mock.calls[0] ?? []
    expect(new Headers(init?.headers).has('x-opencode-session')).toBe(false)
  })

  it('posts to the configured endpoint with the configured key and model', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(chatReply))

    const outcome = await clientWith(fetchMock).chat({ prompt: 'Hello' })

    expect(outcome).toEqual({
      ok: true,
      data: { text: 'Hello back', model: 'gpt-4o-mini' },
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe('https://llm.example/v1/chat/completions')
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer sk-test')
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json')
    expect(JSON.parse(String(init?.body))).toEqual({
      model: 'gpt-4o-mini',
      temperature: 0,
      messages: [{ role: 'user', content: 'Hello' }],
    })
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(init?.redirect).toBe('manual')
  })

  it('sends a configured temperature for an eval endpoint that rejects 0', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(chatReply))

    await clientWith(fetchMock, { temperature: 1 }).chat({ prompt: 'Hello' })

    const [, init] = fetchMock.mock.calls[0] ?? []
    expect(JSON.parse(String(init?.body)).temperature).toBe(1)
  })

  it('aborts a call that exceeds the timeout and returns the typed timeout error', async () => {
    let seenSignal: AbortSignal | undefined
    const hangingFetch: typeof fetch = (_input, init) => {
      seenSignal = init?.signal ?? undefined
      return new Promise<Response>((_resolve, reject) => {
        seenSignal?.addEventListener('abort', () => reject(seenSignal?.reason))
      })
    }

    const outcome = await clientWith(hangingFetch, {}, 10).chat({ prompt: 'Wait' })

    expect(outcome).toEqual({
      ok: false,
      error: { kind: 'timeout', message: expect.stringContaining('timeout') },
    })
    expect(seenSignal?.aborted).toBe(true)
  })

  it.each([
    // The host was reached but nothing accepted the connection: the server or URL is the fix.
    [
      'ECONNREFUSED',
      'The AI provider refused the connection; check the base URL and that the server is running.',
    ],
    // The name never resolved: only the URL can be wrong.
    ['ENOTFOUND', 'The AI provider host could not be found; check the base URL.'],
    // Negative control: the host answered and the connection was then lost, so
    // the request was sent. A branch that treats every fetch failure as
    // unreachable (the old regex matched the bare message 'fetch failed') would
    // classify this as unreachable and fail here.
    ['ECONNRESET', 'The AI provider did not answer; check the network connection and try again.'],
  ])('classifies a transport failure with cause code %s', async (code, message) => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(
        new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) }),
      )

    const outcome = await clientWith(fetchMock).chat({ prompt: 'Hello' })

    expect(outcome).toEqual({ ok: false, error: { kind: 'network', message } })
  })

  it('does not collapse a refused connection and an unresolvable host into one sentence', async () => {
    const messageFor = async (code: string): Promise<string | undefined> => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockRejectedValue(
          new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) }),
        )
      const outcome = await clientWith(fetchMock).chat({ prompt: 'Hello' })
      return outcome.ok ? undefined : outcome.error.message
    }

    // Negative control: the old shared copy made this assertion fail, because
    // both causes rendered "The AI provider could not be reached...".
    expect(await messageFor('ECONNREFUSED')).not.toBe(await messageFor('ENOTFOUND'))
  })

  it('never echoes the raw fetch message when the rejection has no cause code', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'))

    const outcome = await clientWith(fetchMock).chat({ prompt: 'Hello' })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.error.kind).toBe('network')
      expect(outcome.error.message).not.toContain('fetch failed')
    }
  })

  const statusCases: readonly [number, ModelErrorKind][] = [
    [401, 'unauthorized'],
    [403, 'unauthorized'],
    [429, 'rate-limited'],
    [404, 'invalid-response'],
    [400, 'invalid-response'],
    [302, 'invalid-response'],
    [500, 'provider-error'],
    [503, 'provider-error'],
  ]

  for (const [status, kind] of statusCases) {
    it(`maps HTTP ${status} to ${kind}`, async () => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status }))

      const outcome = await clientWith(fetchMock).chat({ prompt: 'Hello' })

      expect(outcome.ok).toBe(false)
      if (!outcome.ok) {
        expect(outcome.error.kind).toBe(kind)
        expect(outcome.error.message).toContain(String(status))
      }
    })
  }

  const modelNotFound = (status: number, model = 'gpt-4o-mini'): Response =>
    jsonResponse(
      {
        error: {
          message: `The model '${model}' does not exist or you do not have access to it.`,
          type: 'invalid_request_error',
          param: 'model',
          code: 'model_not_found',
        },
      },
      status,
    )

  it.each([400, 404])('names the configured model on a model-not-found HTTP %s', async (status) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(modelNotFound(status, 'my-model'))

    const outcome = await clientWith(fetchMock, { model: 'my-model' }).chat({ prompt: 'Hello' })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.error.kind).toBe('invalid-response')
      expect(outcome.error.message).toContain('my-model')
      expect(outcome.error.message).not.toContain('base URL')
    }
  })

  it('names the silently defaulted model when no model is configured', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(modelNotFound(404))

    const outcome = await clientWith(fetchMock, { model: '' }).chat({ prompt: 'Hello' })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.error.message).toContain('gpt-4o-mini')
  })

  it('does not call a context-length 400 a model-not-found error', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        {
          error: {
            message:
              "This model's maximum context length is 128000 tokens. However, your messages resulted in 200000 tokens.",
            type: 'invalid_request_error',
            param: 'messages',
            code: 'context_length_exceeded',
          },
        },
        400,
      ),
    )

    const outcome = await clientWith(fetchMock, { model: 'my-model' }).chat({ prompt: 'Hello' })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.error.message).not.toContain('does not recognise the model')
      expect(outcome.error.message).toContain('HTTP 400')
    }
  })

  it('keeps the base-URL guidance for a bare 404', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('not found', { status: 404 }))

    const outcome = await clientWith(fetchMock).chat({ prompt: 'Hello' })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.error.message).toContain('base URL')
  })

  it.each<[string, string | RegExp]>([
    ['30', '30 seconds'],
    [new Date(Date.now() + 45_000).toUTCString(), /retry in 4[45] seconds/],
    ['later', 'try again shortly'],
  ])('surfaces Retry-After %s on HTTP 429', async (header, expected) => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('', { status: 429, headers: { 'Retry-After': header } }))

    const outcome = await clientWith(fetchMock).chat({ prompt: 'Hello' })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.error.kind).toBe('rate-limited')
      expect(outcome.error.message).toMatch(expected)
    }
  })

  it('treats a vague quota mention as an ordinary 429', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        {
          error: { message: 'Rate limit reached for requests; see your quota and billing page.' },
        },
        429,
      ),
    )

    const outcome = await clientWith(fetchMock).chat({ prompt: 'Hello' })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.error.message).toContain('try again shortly')
  })

  it('shows the Retry-After wait even when the body mentions quota', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'quota reached for requests' } }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '7' },
      }),
    )

    const outcome = await clientWith(fetchMock).chat({ prompt: 'Hello' })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.error.message).toContain('7 seconds')
  })

  it('does not call an HTML error page an out-of-credit account', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('<html>quota billing</html>', {
        status: 429,
        headers: { 'Content-Type': 'text/html' },
      }),
    )

    const outcome = await clientWith(fetchMock).chat({ prompt: 'Hello' })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.error.message).not.toContain('out of quota')
  })

  it('recognises a model error from its code alone', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ error: { code: 'model_not_found' } }, 404))

    const outcome = await clientWith(fetchMock, { model: 'my-model' }).chat({ prompt: 'Hello' })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.error.message).toContain('my-model')
  })

  it('explains quota exhaustion on HTTP 429', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(
        {
          error: {
            message: 'You exceeded your current quota, please check your plan and billing details.',
            type: 'insufficient_quota',
            code: 'insufficient_quota',
          },
        },
        429,
      ),
    )

    const outcome = await clientWith(fetchMock).chat({ prompt: 'Hello' })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.error.kind).toBe('rate-limited')
      expect(outcome.error.message).toContain('quota')
    }
  })

  it('maps a non-JSON answer to invalid-response', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('<html>login</html>', { status: 200 }))

    const outcome = await clientWith(fetchMock).chat({ prompt: 'Hello' })

    expect(outcome).toEqual({
      ok: false,
      error: { kind: 'invalid-response', message: expect.any(String) },
    })
  })

  it('maps JSON without a chat reply to invalid-response', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ choices: [] }))

    const outcome = await clientWith(fetchMock).chat({ prompt: 'Hello' })

    expect(outcome).toEqual({
      ok: false,
      error: { kind: 'invalid-response', message: expect.any(String) },
    })
  })

  it('refuses to call when no endpoint is saved', async () => {
    const fetchMock = vi.fn<typeof fetch>()

    const outcome = await clientWith(fetchMock, { baseUrl: '' }).chat({ prompt: 'Hello' })

    expect(outcome).toEqual({
      ok: false,
      error: { kind: 'not-configured', message: expect.any(String) },
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a base URL that is not http(s)', async () => {
    const fetchMock = vi.fn<typeof fetch>()

    const outcome = await clientWith(fetchMock, { baseUrl: 'file:///tmp/model' }).chat({
      prompt: 'Hello',
    })

    expect(outcome).toEqual({
      ok: false,
      error: { kind: 'not-configured', message: expect.any(String) },
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses to call when no key is saved', async () => {
    const fetchMock = vi.fn<typeof fetch>()

    const outcome = await clientWith(fetchMock, { apiKey: null }).chat({ prompt: 'Hello' })

    expect(outcome).toEqual({
      ok: false,
      error: { kind: 'not-configured', message: expect.any(String) },
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['http://127.0.0.1:11434/v1', 'http://localhost:1234/v1'])(
    'calls a loopback endpoint without a key and sends no Authorization header (%s)',
    async (baseUrl) => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(chatReply))

      const outcome = await clientWith(fetchMock, { baseUrl, apiKey: null }).chat({
        prompt: 'Hello',
      })

      expect(outcome.ok).toBe(true)
      const [, init] = fetchMock.mock.calls[0] ?? []
      const headers = new Headers(init?.headers)
      expect(headers.has('Authorization')).toBe(false)
      expect(headers.get('Content-Type')).toBe('application/json')
    },
  )

  it.each([
    ['no endpoint', { baseUrl: '' }, NO_ENDPOINT_MESSAGE],
    ['an unusable endpoint', { baseUrl: 'file:///tmp/model' }, INVALID_ENDPOINT_MESSAGE],
    ['no key', { apiKey: null }, MISSING_KEY_MESSAGE],
    ['calls off', { disabled: true }, DISABLED_MESSAGE],
  ])('names the one thing missing when there is %s', async (_name, overrides, message) => {
    const outcome = await clientWith(vi.fn<typeof fetch>(), overrides).chat({ prompt: 'Hello' })

    expect(outcome).toEqual({ ok: false, error: { kind: 'not-configured', message } })
  })

  it('reports a settings read failure as not-configured', async () => {
    const client = createModelClient({
      readConfig: () => {
        throw new Error('the secret store is locked')
      },
      fetch: vi.fn<typeof fetch>(),
      timeoutMs: 1000,
    })

    const outcome = await client.chat({ prompt: 'Hello' })

    expect(outcome).toEqual({
      ok: false,
      error: { kind: 'not-configured', message: UNREADABLE_CONNECTION_MESSAGE },
    })
  })
})
