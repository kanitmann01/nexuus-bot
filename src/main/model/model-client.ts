import { z } from 'zod'
import { isLoopbackUrl } from '../../shared/loopback'
import type { ModelChatOutcome, ModelChatRequest, ModelError } from '../../shared/model'
import { SecretReadError } from '../secrets/secrets'
import { gatewayHeaders } from './gateway-session'
import type { ModelCallLedger, ModelCallPurpose } from './model-call-ledger'
import { createModelStream, type ModelStreamPart } from './model-stream'

/** The endpoint details one call resolves from settings and the secret store. */
export interface ModelConfig {
  readonly baseUrl: string
  readonly model: string
  readonly apiKey: string | null
  /** True when the user turned AI calls off; nothing may be sent. */
  readonly disabled?: boolean
  /**
   * Sampling temperature. Production never sets it (the legacy adapter's 0);
   * an eval harness may, because some reasoning models reject 0.
   */
  readonly temperature?: number
}

export interface ModelClientDependencies {
  /** Resolved per call, so a saved endpoint applies without a restart. */
  readonly readConfig: () => ModelConfig
  readonly fetch: typeof fetch
  readonly timeoutMs: number
  readonly ledger?: ModelCallLedger
}

export type ModelCallRequest = ModelChatRequest & {
  readonly purpose?: ModelCallPurpose
  readonly callId?: string
}

export interface ModelClient {
  chat(request: ModelCallRequest): Promise<ModelChatOutcome>
  stream?(
    question: string,
    signal: AbortSignal,
    onActivity?: () => void,
  ): AsyncIterable<ModelStreamPart>
}

/** Mirrors the legacy Python adapter's 30 second request cap. */
export const DEFAULT_MODEL_TIMEOUT_MS = 30_000

/** The legacy adapter's default model, named when the configured model is empty. */
export const DEFAULT_MODEL_NAME = 'gpt-4o-mini'

/** No key is saved: the user must add one before anything can be sent. */
export const MISSING_KEY_MESSAGE = 'An AI key is needed; add it in settings.'
/** The master switch is off; nothing is sent until it is turned back on. */
export const DISABLED_MESSAGE = 'AI calls are turned off in settings.'
/** No base URL is saved at all. */
export const NO_ENDPOINT_MESSAGE = 'No AI endpoint is saved; set the base URL in settings.'
/** A base URL is saved but it is not a usable http(s) endpoint. */
export const INVALID_ENDPOINT_MESSAGE =
  'The saved AI endpoint is not a valid http(s) URL; fix it in settings.'
/** A stored key exists but the OS keychain would not return it. */
export const UNREADABLE_KEY_MESSAGE =
  'The saved AI key could not be read from secure storage; add it again in settings.'
/** Any other failure while reading the connection settings. */
export const UNREADABLE_CONNECTION_MESSAGE = 'The AI connection could not be read.'

/** A readConfig failure is either a broken stored secret or an unknown error. */
export const configErrorMessage = (error: unknown): string =>
  error instanceof SecretReadError ? UNREADABLE_KEY_MESSAGE : UNREADABLE_CONNECTION_MESSAGE

/** The subset of an OpenAI chat reply the client reads. */
const providerReplySchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
})

const failure = (kind: ModelError['kind'], message: string): ModelChatOutcome => ({
  ok: false,
  error: { kind, message },
})

const timeoutError = (timeoutMs: number): ModelError => ({
  kind: 'timeout',
  message: `The AI provider did not answer within ${timeoutMs / 1000} seconds (timeout).`,
})

/**
 * The `/chat/completions` URL for a configured base, or null when the base is
 * not a usable http(s) address. The path is never rewritten beyond the trailing
 * slash: the caller supplies the API base (usually ending in `/v1`).
 */
export const chatCompletionsUrl = (baseUrl: string): string | null => {
  const trimmed = baseUrl.trim()
  if (!trimmed || !URL.canParse(trimmed)) {
    return null
  }
  const url = new URL(trimmed)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null
  }
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/chat/completions`
  return url.toString()
}

export const chatRequestBody = (config: ModelConfig, prompt: string, stream = false): string =>
  JSON.stringify({
    model: config.model,
    temperature: config.temperature ?? 0,
    messages: [{ role: 'user', content: prompt }],
    ...(stream ? { stream: true } : {}),
  })

const modelLabel = (model: string): string => model.trim() || DEFAULT_MODEL_NAME

/** Reads an error body without letting a broken stream hide the HTTP status. */
const errorBody = async (response: Response): Promise<string> => {
  try {
    // Only a diagnostic excerpt is needed; a huge HTML page must not stall the error path.
    return (await response.text()).slice(0, 4096)
  } catch {
    return ''
  }
}

/** The provider's error object, or the top-level object when it has no `error` wrapper. */
const providerError = (body: string): Record<string, unknown> | undefined => {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object') return undefined
  const record = parsed as Record<string, unknown>
  return record.error && typeof record.error === 'object'
    ? (record.error as Record<string, unknown>)
    : record
}

/** A 400/404 only blames the model when the provider says the model is the problem. */
const isModelNotFound = (body: string): boolean => {
  const error = providerError(body)
  if (!error) return false
  const field = (name: string): string =>
    typeof error[name] === 'string' ? (error[name] as string) : ''
  // Codes and types are exact, so they are matched exactly: a context-length
  // 400 is also an `invalid_request_error` and must not be read as a model error.
  if (
    /model_not_found|unknown_model|invalid_model|model_not_supported/i.test(
      `${field('code')} ${field('type')}`,
    )
  ) {
    return true
  }
  const message = field('message')
  return (
    (field('param') === 'model' || /\bmodel\b/i.test(message)) &&
    /(not found|does not exist|unknown|no such|unrecognized|not supported)/i.test(message)
  )
}

const retryAfterSeconds = (value: string | null): number | undefined => {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  if (/^\d+$/.test(trimmed)) return Number(trimmed)
  const date = Date.parse(trimmed)
  if (Number.isNaN(date)) return undefined
  return Math.max(0, Math.ceil((date - Date.now()) / 1000))
}

/** Out-of-credit wording only; a bare mention of quota or billing is an ordinary 429. */
const isQuotaExhausted = (body: string): boolean =>
  /insufficient_quota|exceeded your current quota|out of credit|credit balance|insufficient funds|billing hard limit/i.test(
    body,
  )

/**
 * One mapping from an HTTP failure to a typed, user-facing error, shared by the
 * one-shot client and the streaming Ask path so both diagnose identically.
 */
export const httpError = async (response: Response, model: string): Promise<ModelError> => {
  const { status } = response
  const body = await errorBody(response)
  if (status >= 300 && status < 400) {
    return {
      kind: 'invalid-response',
      message: `The AI provider answered a redirect (HTTP ${status}, possibly a login page), not the API; check the base URL.`,
    }
  }
  if (status === 401 || status === 403) {
    return {
      kind: 'unauthorized',
      message: `The AI provider rejected the API key (HTTP ${status}); check the key.`,
    }
  }
  if (status === 429) {
    // A real wait is more actionable than an ambiguous body, so it wins first.
    const retry = retryAfterSeconds(response.headers.get('Retry-After'))
    if (retry !== undefined) {
      return {
        kind: 'rate-limited',
        message: `The AI provider is rate limiting requests (HTTP 429); retry in ${retry} second${retry === 1 ? '' : 's'}.`,
      }
    }
    if (isQuotaExhausted(body)) {
      return {
        kind: 'rate-limited',
        message: `The AI provider reports the account is out of quota or credit (HTTP 429); check the plan or billing, then try again.`,
      }
    }
    return {
      kind: 'rate-limited',
      message: 'The AI provider is rate limiting requests (HTTP 429); try again shortly.',
    }
  }
  if ((status === 404 || status === 400) && isModelNotFound(body)) {
    return {
      kind: 'invalid-response',
      field: 'model',
      message: `The AI provider does not recognise the model "${modelLabel(model)}" (HTTP ${status}); check the model name in settings.`,
    }
  }
  if (status === 404) {
    return {
      kind: 'invalid-response',
      field: 'base-url',
      message:
        'The AI provider answered HTTP 404; the base URL is likely not the API base (it usually ends in /v1).',
    }
  }
  if (status >= 500) {
    return {
      kind: 'provider-error',
      message: `The AI provider failed on its own side (HTTP ${status}); nothing is wrong with the key or base URL, so try again in a moment.`,
    }
  }
  return {
    kind: 'invalid-response',
    message: `The AI provider refused the request (HTTP ${status}).`,
  }
}

/** The system code under a fetch rejection: undici puts it on `cause`, not the TypeError. */
const transportCode = (error: unknown): string | undefined => {
  if (!(error instanceof Error)) return undefined
  const cause = error.cause
  const code =
    cause && typeof cause === 'object' && 'code' in cause
      ? (cause as { code?: unknown }).code
      : (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

const transportError = (error: unknown, signal: AbortSignal, timeoutMs: number): ModelError => {
  if (signal.aborted) {
    return timeoutError(timeoutMs)
  }
  const code = transportCode(error)
  const message = (() => {
    switch (code) {
      case 'ECONNREFUSED':
        return 'The AI provider refused the connection; check the base URL and that the server is running.'
      case 'ENOTFOUND':
      case 'EAI_AGAIN':
        return 'The AI provider host could not be found; check the base URL.'
      case 'EHOSTUNREACH':
      case 'ENETUNREACH':
        return 'The AI provider could not be reached; check the base URL and the network.'
      default:
        return 'The AI provider did not answer; check the network connection and try again.'
    }
  })()
  return { kind: 'network', message }
}

/** A chat request that may carry the already-built body, so the wire and the ledger share one string. */
type RawChatRequest = ModelCallRequest & { readonly body?: string }

/**
 * One-shot model client: no retries, no streaming, a hard timeout on every
 * call. Endpoint, model and key are read from settings on each call, and every
 * expected failure resolves as a typed `ModelError` instead of throwing.
 */
const createRawModelClient = (
  dependencies: ModelClientDependencies,
): {
  chat(request: RawChatRequest): Promise<ModelChatOutcome>
} => ({
  chat: async (request: RawChatRequest) => {
    let config: ModelConfig
    try {
      config = dependencies.readConfig()
    } catch (error) {
      return failure('not-configured', configErrorMessage(error))
    }

    if (config.disabled) {
      return failure('not-configured', DISABLED_MESSAGE)
    }
    const endpoint = chatCompletionsUrl(config.baseUrl)
    const apiKey = config.apiKey?.trim() ?? ''
    const loopback = isLoopbackUrl(config.baseUrl)
    // The same order as readiness: the key first, so a fresh profile is told the
    // one thing it can act on, then the endpoint.
    if (!apiKey && !loopback) {
      return failure('not-configured', MISSING_KEY_MESSAGE)
    }
    if (endpoint === null) {
      return failure(
        'not-configured',
        config.baseUrl ? INVALID_ENDPOINT_MESSAGE : NO_ENDPOINT_MESSAGE,
      )
    }

    const signal = AbortSignal.timeout(dependencies.timeoutMs)
    const requestBody = request.body ?? chatRequestBody(config, request.prompt)
    let response: Response
    try {
      response = await dependencies.fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(loopback ? {} : { Authorization: `Bearer ${apiKey}` }),
          ...gatewayHeaders(config.baseUrl),
        },
        body: requestBody,
        signal,
        // A 3xx is an answer to report, not a login page to chase.
        redirect: 'manual',
      })
    } catch (error) {
      return { ok: false, error: transportError(error, signal, dependencies.timeoutMs) }
    }

    if (!response.ok) {
      return { ok: false, error: await httpError(response, config.model) }
    }

    let body: unknown
    try {
      body = await response.json()
    } catch {
      if (signal.aborted) {
        return { ok: false, error: timeoutError(dependencies.timeoutMs) }
      }
      return failure(
        'invalid-response',
        'The AI provider answered something that is not JSON; check the base URL is an OpenAI-compatible API.',
      )
    }

    const parsed = providerReplySchema.safeParse(body)
    const choice = parsed.success ? parsed.data.choices[0] : undefined
    if (!choice) {
      return failure(
        'invalid-response',
        'The AI provider answered JSON that is not an OpenAI chat reply; check the base URL is an OpenAI-compatible API.',
      )
    }

    return { ok: true, data: { text: choice.message.content, model: config.model } }
  },
})

/** The ledger is inserted before egress and finalized before returning a result. */
export const createModelClient = (
  dependencies: ModelClientDependencies,
): ModelClient & {
  stream(
    question: string,
    signal: AbortSignal,
    onActivity?: () => void,
  ): AsyncIterable<ModelStreamPart>
} => ({
  async chat(request) {
    let config: ModelConfig
    try {
      config = dependencies.readConfig()
    } catch (error) {
      return failure('not-configured', configErrorMessage(error))
    }
    // Nothing may be sent, so nothing is recorded: the stream path checks this first too.
    if (config.disabled) return failure('not-configured', DISABLED_MESSAGE)
    const endpoint = chatCompletionsUrl(config.baseUrl)
    if (!endpoint || (!config.apiKey?.trim() && !isLoopbackUrl(config.baseUrl)))
      return createRawModelClient({ ...dependencies, readConfig: () => config }).chat(request)
    // One body string is recorded and sent, so the ledger cannot drift from the wire.
    const body = chatRequestBody(config, request.prompt)
    let finish: ReturnType<ModelCallLedger['begin']> | undefined
    try {
      finish = dependencies.ledger?.begin(
        endpoint,
        request.purpose ?? 'model_chat',
        request.callId,
        {
          requestText: body,
        },
      )
    } catch {
      return failure('provider-error', 'The AI call could not be recorded; no request was sent.')
    }
    const requestBytes = Buffer.byteLength(body)
    try {
      const result = await createRawModelClient({ ...dependencies, readConfig: () => config }).chat(
        { ...request, body },
      )
      finish?.(result.ok ? 'complete' : 'error', {
        requestBytes,
        responseBytes: result.ok ? Buffer.byteLength(result.data.text) : 0,
        responseText: result.ok ? result.data.text : undefined,
      })
      return result
    } catch (error) {
      finish?.('error', { requestBytes, responseBytes: null })
      throw error
    }
  },
  stream: (question, signal, onActivity) =>
    createModelStream(dependencies, question, signal, onActivity),
})
