// @vitest-environment node
// The unconfigured stream path must send nothing anywhere: not through the
// injected fetch, not through the global fetch (a hard-coded fallback address
// cannot be seen by an e2e listener, so it is observed here), and it must not
// open a ledger row.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SecretReadError } from '../secrets/secrets'
import {
  createModelClient,
  MISSING_KEY_MESSAGE,
  type ModelConfig,
  UNREADABLE_KEY_MESSAGE,
} from './model-client'

const good: ModelConfig = { baseUrl: 'https://llm.example/v1', model: 'm', apiKey: 'sk-test' }

afterEach(() => vi.restoreAllMocks())

describe('blocked model stream sends nothing', () => {
  it.each<[string, Partial<ModelConfig>]>([
    ['empty endpoint', { baseUrl: '' }],
    ['blank endpoint', { baseUrl: '   ' }],
    ['unusable scheme', { baseUrl: 'ftp://127.0.0.1:9/v1' }],
    ['missing key', { apiKey: null }],
    ['blank key', { apiKey: '  ' }],
    ['AI calls off', { disabled: true }],
  ])('%s', async (_name, overrides) => {
    const globalFetch = vi.spyOn(globalThis, 'fetch')
    const injected = vi.fn()
    const begin = vi.fn()
    const client = createModelClient({
      readConfig: () => ({ ...good, ...overrides }),
      fetch: injected as never,
      timeoutMs: 1000,
      ledger: { begin } as never,
    })
    const parts: { type: string; error?: { kind: string } }[] = []
    for await (const part of client.stream('q', new AbortController().signal)) parts.push(part)
    expect(parts).toEqual([
      { type: 'error', error: expect.objectContaining({ kind: 'not-configured' }) },
    ])
    expect(injected).not.toHaveBeenCalled()
    expect(globalFetch).not.toHaveBeenCalled()
    expect(begin).not.toHaveBeenCalled()
  })

  it('names the master switch when AI calls are off', async () => {
    const injected = vi.fn()
    const client = createModelClient({
      readConfig: () => ({ ...good, disabled: true }),
      fetch: injected as never,
      timeoutMs: 1000,
    })
    const parts: unknown[] = []
    for await (const part of client.stream('q', new AbortController().signal)) parts.push(part)
    const message = 'AI calls are turned off in settings.'
    expect(parts).toEqual([{ type: 'error', error: { kind: 'not-configured', message } }])
    expect(await client.chat({ prompt: 'q' })).toEqual({
      ok: false,
      error: { kind: 'not-configured', message },
    })
    expect(injected).not.toHaveBeenCalled()
  })

  it.each<[string, () => ModelConfig, string]>([
    [
      'missing key with no base URL',
      () => ({ ...good, baseUrl: '', apiKey: null }),
      MISSING_KEY_MESSAGE,
    ],
    [
      'unreadable stored secret',
      () => {
        throw new SecretReadError()
      },
      UNREADABLE_KEY_MESSAGE,
    ],
  ])('reports %s without sending', async (_name, readConfig, message) => {
    const injected = vi.fn()
    const client = createModelClient({ readConfig, fetch: injected as never, timeoutMs: 1000 })
    const parts: unknown[] = []
    for await (const part of client.stream('q', new AbortController().signal)) parts.push(part)
    expect(parts).toEqual([{ type: 'error', error: { kind: 'not-configured', message } }])
    expect(injected).not.toHaveBeenCalled()
  })
})
