import type { ModelError } from '../../shared/model'
import {
  chatCompletionsUrl,
  chatRequestBody,
  type ModelClientDependencies,
  statusError,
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
  } catch {
    yield {
      type: 'error',
      error: { kind: 'not-configured', message: 'The AI connection could not be read.' },
    }
    return
  }
  const endpoint = chatCompletionsUrl(config.baseUrl)
  if (!endpoint || !config.apiKey?.trim()) {
    yield {
      type: 'error',
      error: {
        kind: 'not-configured',
        message: !endpoint
          ? 'No AI endpoint is saved; set the base URL in settings.'
          : 'No AI key is saved; add the key in settings.',
      },
    }
    return
  }
  const body = chatRequestBody(config, question, true)
  const finish = deps.ledger?.begin(endpoint, 'ask')
  const requestBytes = Buffer.byteLength(body)
  let responseBytes = 0
  let finalized = false
  const finalize = (outcome: 'complete' | 'error' | 'cancelled'): void => {
    if (!finalized) {
      finish?.(outcome, { requestBytes, responseBytes })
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
    idle = setTimeout(() => timeout('idle'), 15_000)
  }
  resetIdle()
  const overall = setTimeout(() => timeout('overall'), 120_000)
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
          Authorization: `Bearer ${config.apiKey.trim()}`,
        },
        body,
        signal: controller.signal,
        redirect: 'manual',
      }),
      aborted,
    ])
    if (!response.ok) {
      finalize('error')
      yield { type: 'error', error: statusError(response.status) }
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
            message:
              timedOut === 'overall'
                ? 'The AI provider exceeded the 120-second overall limit (timeout).'
                : 'The AI provider did not answer within 15 seconds (timeout).',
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
