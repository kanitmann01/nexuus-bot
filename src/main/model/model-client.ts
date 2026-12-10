import { z } from 'zod'
import { isLoopbackUrl } from '../../shared/loopback'
import type { ModelChatOutcome, ModelChatRequest, ModelError } from '../../shared/model'
import { SecretReadError } from '../secrets/secrets'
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

/** No key is saved: the user must add one before anything can be sent. */
export const MISSING_KEY_MESSAGE = 'An AI key is needed; add it in settings.'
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

export const statusError = (status: number): ModelError => {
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
    return {
      kind: 'rate-limited',
      message: 'The AI provider is rate limiting requests (HTTP 429); try again shortly.',
    }
  }
  if (status === 404) {
    return {
      kind: 'invalid-response',
      message:
        'The AI provider answered HTTP 404; the base URL is likely not the API base (it usually ends in /v1).',
    }
  }
  if (status >= 500) {
    return {
      kind: 'provider-error',
      message: `The AI provider failed on its own side (HTTP ${status}); nothing is wrong with the key or base URL.`,
    }
  }
  return {
    kind: 'invalid-response',
    message: `The AI provider refused the request (HTTP ${status}).`,
  }
}

const transportError = (error: unknown, signal: AbortSignal, timeoutMs: number): ModelError => {
  if (signal.aborted) {
    return timeoutError(timeoutMs)
  }
  const detail = error instanceof Error ? error.message : String(error)
  return { kind: 'network', message: `The AI provider did not answer: ${detail}` }
}

/**
 * One-shot model client: no retries, no streaming, a hard timeout on every
 * call. Endpoint, model and key are read from settings on each call, and every
 * expected failure resolves as a typed `ModelError` instead of throwing.
 */
const createRawModelClient = (dependencies: ModelClientDependencies): ModelClient => ({
  chat: async (request) => {
    let config: ModelConfig
    try {
      config = dependencies.readConfig()
    } catch (error) {
      return failure('not-configured', configErrorMessage(error))
    }

    if (config.disabled) {
      return failure('not-configured', 'AI calls are turned off in settings.')
    }
    const endpoint = chatCompletionsUrl(config.baseUrl)
    const apiKey = config.apiKey?.trim() ?? ''
    const loopback = isLoopbackUrl(config.baseUrl)
    // A missing key is the first thing to fix, even when no base URL is saved
    // yet: the fresh-profile message must ask for the key, not the endpoint.
    if (!apiKey && !loopback) {
      return failure('not-configured', MISSING_KEY_MESSAGE)
    }
    if (endpoint === null) {
      return failure('not-configured', 'No AI endpoint is saved; set the base URL in settings.')
    }

    const signal = AbortSignal.timeout(dependencies.timeoutMs)
    let response: Response
    try {
      response = await dependencies.fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(loopback ? {} : { Authorization: `Bearer ${apiKey}` }),
        },
        body: chatRequestBody(config, request.prompt),
        signal,
        // A 3xx is an answer to report, not a login page to chase.
        redirect: 'manual',
      })
    } catch (error) {
      return { ok: false, error: transportError(error, signal, dependencies.timeoutMs) }
    }

    if (!response.ok) {
      return { ok: false, error: statusError(response.status) }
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
    const endpoint = chatCompletionsUrl(config.baseUrl)
    if (!endpoint || (!config.apiKey?.trim() && !isLoopbackUrl(config.baseUrl)))
      return createRawModelClient({ ...dependencies, readConfig: () => config }).chat(request)
    let finish: ReturnType<ModelCallLedger['begin']> | undefined
    try {
      finish = dependencies.ledger?.begin(endpoint, request.purpose ?? 'model_chat', request.callId)
    } catch {
      return failure('provider-error', 'The AI call could not be recorded; no request was sent.')
    }
    const requestBytes = Buffer.byteLength(chatRequestBody(config, request.prompt))
    try {
      const result = await createRawModelClient({ ...dependencies, readConfig: () => config }).chat(
        request,
      )
      finish?.(result.ok ? 'complete' : 'error', {
        requestBytes,
        responseBytes: result.ok ? Buffer.byteLength(result.data.text) : 0,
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
