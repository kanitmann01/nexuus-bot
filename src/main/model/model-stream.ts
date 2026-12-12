import { isLoopbackUrl } from '../../shared/loopback'
import type { ModelError } from '../../shared/model'
import { ASK_IDLE_MS, ASK_OVERALL_MS, ASK_TIMEOUT_MESSAGES } from '../deadlines'
import { gatewayHeaders } from './gateway-session'
import { appendBounded } from './model-call-ledger'
import {
  chatCompletionsUrl,
  chatRequestBody,
  configErrorMessage,
  DISABLED_MESSAGE,
  httpError,
  INVALID_ENDPOINT_MESSAGE,
  MISSING_KEY_MESSAGE,
  type ModelClientDependencies,
  NO_ENDPOINT_MESSAGE,
} from './model-client'

export type ModelStreamPart =
  | { type: 'text'; text: string }
  | { type: 'complete' }
  | { type: 'error'; error: ModelError }
const invalid = (): ModelStreamPart => ({
  type: 'error',
  error: {
    kind: 'invalid-response',
    message: 'The AI provider returned an invalid streaming response.',
  },
})
const truncated = (): ModelStreamPart => ({
  type: 'error',
  error: { kind: 'invalid-response', message: 'The answer was truncated.' },
})

/** Parses SSE incrementally; neither EOF nor a finish reason alone proves success. */
export async function* createModelStream(
  deps: ModelClientDependencies,
  question: string,
  external: AbortSignal,
  onActivity?: () => void,
): AsyncGenerator<ModelStreamPart> {
  let config: ReturnType<typeof deps.readConfig>
  try {
    config = deps.readConfig()
  } catch (error) {
    yield {
      type: 'error',
      error: { kind: 'not-configured', message: configErrorMessage(error) },
    }
    return
  }
  if (config.disabled) {
    yield {
      type: 'error',
      error: { kind: 'not-configured', message: DISABLED_MESSAGE },
    }
    return
  }
  const endpoint = chatCompletionsUrl(config.baseUrl)
  const loopback = isLoopbackUrl(config.baseUrl)
  // Ask for the key first: on a fresh profile the base URL is blank too, and
  // "add an AI key" is the actionable message.
  if (!config.apiKey?.trim() && !loopback) {
    yield {
      type: 'error',
      error: { kind: 'not-configured', message: MISSING_KEY_MESSAGE },
    }
    return
  }
  if (!endpoint) {
    yield {
      type: 'error',
      error: {
        kind: 'not-configured',
        message: config.baseUrl ? INVALID_ENDPOINT_MESSAGE : NO_ENDPOINT_MESSAGE,
      },
    }
    return
  }
  const body = chatRequestBody(config, question, true)
  let finish: ReturnType<NonNullable<typeof deps.ledger>['begin']> | undefined
  try {
    // The body is recorded in the same insert that precedes egress.
    finish = deps.ledger?.begin(endpoint, 'ask', undefined, { requestText: body })
  } catch {
    yield {
      type: 'error',
      error: {
        kind: 'provider-error',
        message: 'The AI call could not be recorded; no request was sent.',
      },
    }
    return
  }
  const requestBytes = Buffer.byteLength(body)
  let responseBytes = 0
  // Text is kept only up to the ledger cap; the byte count keeps counting.
  let responseText = ''
  let responseTextBytes = 0
  let responseTruncated = false
  let finalized = false
  const finalize = (outcome: 'complete' | 'error' | 'cancelled'): void => {
    if (!finalized) {
      finish?.(outcome, {
        requestBytes,
        responseBytes,
        responseText: outcome === 'error' ? undefined : responseText,
        responseTruncated,
      })
      finalized = true
    }
  }
  const controller = new AbortController()
  let timedOut: 'idle' | 'overall' | undefined
  let idle: ReturnType<typeof setTimeout> | undefined
  const timeout = (kind: 'idle' | 'overall'): void => {
    timedOut = kind
    controller.abort()
  }
  const resetIdle = (): void => {
    clearTimeout(idle)
    if (!onActivity) idle = setTimeout(() => timeout('idle'), ASK_IDLE_MS)
  }
  resetIdle()
  const overall = onActivity ? undefined : setTimeout(() => timeout('overall'), ASK_OVERALL_MS)
  const cancel = (): void => {
    controller.abort()
    try {
      finalize(
        external.reason === 'invalid-response' || external.reason === 'timeout'
          ? 'error'
          : 'cancelled',
      )
    } catch {
      /* service reports a failure if possible */
    }
  }
  external.addEventListener('abort', cancel, { once: true })
  if (external.aborted) cancel()
  // Race operations against abort even when a fetch or reader ignores its signal.
  const aborted = new Promise<never>((_resolve, reject) => {
    if (controller.signal.aborted) reject(new Error('aborted'))
    else
      controller.signal.addEventListener('abort', () => reject(new Error('aborted')), {
        once: true,
      })
  })
  let outcome: 'complete' | 'error' | 'cancelled' = 'error'
  try {
    const response = await Promise.race([
      deps.fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(loopback ? {} : { Authorization: `Bearer ${config.apiKey?.trim() ?? ''}` }),
          ...gatewayHeaders(config.baseUrl),
        },
        body,
        signal: controller.signal,
        redirect: 'manual',
      }),
      aborted,
    ])
    if (!response.ok) {
      finalize('error')
      yield { type: 'error', error: await httpError(response, config.model) }
      return
    }
    if (!response.body) {
      finalize('error')
      yield invalid()
      return
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let data: string[] = []
    let stopped = false
    for (;;) {
      const item = await Promise.race([reader.read(), aborted])
      if (item.done) {
        finalize('error')
        yield invalid()
        return
      }
      resetIdle()
      onActivity?.()
      buffer += decoder.decode(item.value, { stream: true })
      while (buffer.includes('\n')) {
        const newline = buffer.indexOf('\n')
        let line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        if (line === '') {
          if (!data.length) continue
          const frame = data.join('\n')
          data = []
          if (frame === '[DONE]') {
            if (!stopped) {
              finalize('error')
              yield invalid()
              return
            }
            outcome = 'complete'
            finalize(outcome)
            yield { type: 'complete' }
            return
          }
          let parsed: unknown
          try {
            parsed = JSON.parse(frame)
          } catch {
            finalize('error')
            yield invalid()
            return
          }
          if (
            !parsed ||
            typeof parsed !== 'object' ||
            !('choices' in parsed) ||
            !Array.isArray(parsed.choices)
          ) {
            finalize('error')
            yield invalid()
            return
          }
          for (const choice of parsed.choices) {
            if (!choice || typeof choice !== 'object') {
              finalize('error')
              yield invalid()
              return
            }
            if (choice.index !== 0) continue
            if (!choice.delta || typeof choice.delta !== 'object' || Array.isArray(choice.delta)) {
              finalize('error')
              yield invalid()
              return
            }
            const content: unknown = choice.delta.content
            if (content !== undefined && content !== null && typeof content !== 'string') {
              finalize('error')
              yield invalid()
              return
            }
            if (typeof content === 'string' && content) {
              responseBytes += Buffer.byteLength(content)
              if (!responseTruncated) {
                const kept = appendBounded(responseText, responseTextBytes, content)
                responseText = kept.text
                responseTextBytes = kept.bytes
                responseTruncated = kept.truncated
              }
              yield { type: 'text', text: content }
            }
            if (choice.finish_reason != null) {
              if (choice.finish_reason !== 'stop') {
                finalize('error')
                yield truncated()
                return
              }
              stopped = true
            }
          }
        } else if (!line.startsWith(':')) {
          const colon = line.indexOf(':')
          const field = colon < 0 ? line : line.slice(0, colon)
          let value = colon < 0 ? '' : line.slice(colon + 1)
          if (value.startsWith(' ')) value = value.slice(1)
          if (field === 'data') data.push(value)
        }
      }
    }
  } catch {
    if (external.aborted) {
      outcome = 'cancelled'
      return
    }
    finalize('error')
    yield {
      type: 'error',
      error: timedOut
        ? {
            kind: 'timeout',
            message: ASK_TIMEOUT_MESSAGES[timedOut],
          }
        : { kind: 'network', message: 'The AI provider did not answer: connection failed.' },
    }
  } finally {
    clearTimeout(idle)
    clearTimeout(overall)
    external.removeEventListener('abort', cancel)
    finalize(outcome)
  }
}
