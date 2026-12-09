// @vitest-environment node
// A streaming call whose ledger row cannot be written must fail closed: the
// caller gets the same typed provider error as the one-shot path and nothing is
// sent anywhere (injected fetch or global fetch).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createModelCallLedger } from './model-call-ledger'
import { createModelClient, type ModelConfig } from './model-client'

const config: ModelConfig = { baseUrl: 'https://llm.example/v1', model: 'm', apiKey: 'sk-test' }

afterEach(() => vi.restoreAllMocks())

const collect = async (stream: AsyncIterable<unknown>): Promise<unknown[]> => {
  const parts: unknown[] = []
  for await (const part of stream) parts.push(part)
  return parts
}

describe('streaming fails closed when the ledger cannot record the call', () => {
  it('yields provider-error and never calls fetch when begin throws', async () => {
    const globalFetch = vi.spyOn(globalThis, 'fetch')
    const fetch = vi.fn<typeof globalThis.fetch>()
    const begin = vi.fn(() => {
      throw new Error('disk full')
    })
    const client = createModelClient({
      readConfig: () => config,
      fetch,
      timeoutMs: 1000,
      ledger: { begin } as never,
    })

    const parts = await collect(client.stream('q', new AbortController().signal))

    expect(begin).toHaveBeenCalledTimes(1)
    expect(parts).toEqual([
      { type: 'error', error: { kind: 'provider-error', message: expect.any(String) } },
    ])
    expect(fetch).not.toHaveBeenCalled()
    expect(globalFetch).not.toHaveBeenCalled()
  })

  it('reports the same error as the one-shot path and leaks no internals', async () => {
    const begin = () => {
      throw new Error('SQLITE_FULL: secret-path/nexuus.db')
    }
    const fetch = vi.fn<typeof globalThis.fetch>()
    const client = createModelClient({
      readConfig: () => config,
      fetch,
      timeoutMs: 1000,
      ledger: { begin } as never,
    })
    const oneShot = await client.chat({ prompt: 'q' })
    const parts = await collect(client.stream('q', new AbortController().signal))

    expect(oneShot.ok).toBe(false)
    if (oneShot.ok) throw new Error('one-shot should fail')
    expect(parts).toEqual([{ type: 'error', error: oneShot.error }])
    expect(JSON.stringify(parts)).not.toContain('SQLITE_FULL')
    expect(fetch).not.toHaveBeenCalled()
  })

  describe('with a real database whose ledger table is gone', () => {
    let dir: string
    let db: DatabaseHandle
    afterEach(() => {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    })

    it('sends nothing and writes no row', async () => {
      dir = mkdtempSync(join(tmpdir(), 'model-stream-ledger-'))
      db = openDatabase(dir)
      const ledger = createModelCallLedger(db)
      db.sqlite.exec('DROP TABLE model_calls')
      const fetch = vi.fn<typeof globalThis.fetch>()
      const client = createModelClient({ readConfig: () => config, ledger, timeoutMs: 1000, fetch })

      const parts = await collect(client.stream('q', new AbortController().signal))

      expect(parts).toEqual([
        { type: 'error', error: { kind: 'provider-error', message: expect.any(String) } },
      ])
      expect(fetch).not.toHaveBeenCalled()
    })
  })
})
