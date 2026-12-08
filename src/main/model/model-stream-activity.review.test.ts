// @vitest-environment node
// Checker-authored review test for #40's folded #133: when the ask service supplies `onActivity`
// it owns the deadlines, so the stream adapter must not arm a second timer of its own.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createModelClient } from './model-client'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('model stream with an activity callback (review)', () => {
  it('a silent provider is not timed out by the stream itself', async () => {
    // pins: a second 15 s / 120 s deadline owner re-armed inside model-stream.ts
    const model = createModelClient({
      readConfig: () => ({ baseUrl: 'https://example.test', model: 'm', apiKey: 'k' }),
      timeoutMs: 1000,
      fetch: async (_url, init) =>
        new Response(
          new ReadableStream({
            start(controller) {
              init?.signal?.addEventListener('abort', () =>
                controller.error(new DOMException('aborted', 'AbortError')),
              )
            },
          }),
        ),
    })
    const signal = new AbortController()
    let settled = false
    const pending = model
      .stream?.('q', signal.signal, () => {})
      [Symbol.asyncIterator]()
      .next()
      .then(() => {
        settled = true
      })
    await vi.advanceTimersByTimeAsync(130_000)
    expect(settled).toBe(false)
    signal.abort()
    await pending
  })
})
