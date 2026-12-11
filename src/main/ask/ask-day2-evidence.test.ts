// @vitest-environment node
// Verifier tests for #48: the day-2 evidence travels in memory only, and the
// ledger still holds purpose and byte counts. Stub models prove wiring, never learning.
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createMemoryGate } from '../memory/memory-gate'
import { createModelCallLedger } from '../model/model-call-ledger'
import { createModelClient } from '../model/model-client'
import { createAskService } from './ask-service'

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
const SECRET = 'ZEBRA-QUOKKA-7731 receipt total'

class Sender extends EventEmitter {
  send = vi.fn()
  isDestroyed = () => false
}

let tmp: string
let db: DatabaseHandle

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'nexuus-day2-'))
  db = openDatabase(tmp)
})
afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
  vi.restoreAllMocks()
})

const frames = (text: string): string =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n` +
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n` +
  'data: [DONE]\n\n'

describe('day-2 evidence is carried in memory and persisted nowhere', () => {
  it('reaches the second prompt, leaves no trace outside the ledger, and the ledger keeps the bounded text', async () => {
    const bodies: string[] = []
    const logs: unknown[][] = []
    for (const method of ['log', 'error', 'warn', 'info', 'debug'] as const)
      vi.spyOn(console, method).mockImplementation((...args) => void logs.push(args))
    const provider = createModelClient({
      readConfig: () => ({ baseUrl: 'https://model.example/v1', model: 'm', apiKey: 'k' }),
      timeoutMs: 1000,
      ledger: createModelCallLedger(db),
      fetch: async (_url, init) => {
        const body = String(init?.body)
        bodies.push(body)
        return new Response(
          frames(
            body.includes('Tool feedback-list result')
              ? 'Done.'
              : '```nexuus-tool\n{"tool":"feedback-list"}\n```',
          ),
          { headers: { 'Content-Type': 'text/event-stream' } },
        )
      },
    })
    const service = createAskService({
      provider: provider as never,
      navigationTargets: { appFileUrl: APP_URL, devServerUrl: undefined },
      database: db,
      confirm: async () => true,
      memory: createMemoryGate({ database: db, ledger: createModelCallLedger(db) }),
    })
    const sender = new Sender()
    const ask = (n: number, question: string) =>
      service.start({
        sender: sender as never,
        senderUrl: APP_URL,
        payload: { requestId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, question },
      })
    await ask(1, SECRET)
    const firstRound = bodies.length
    await ask(2, 'second question')
    // carried: the second ask's first model body names the first question and its tool outcome
    const secondFirst = bodies[firstRound] ?? ''
    expect(secondFirst).toContain('ZEBRA-QUOKKA-7731')
    expect(secondFirst).toContain('feedback-list')
    // persisted nowhere but the ledger: the ledger is the one place that keeps the text
    const tables = db.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[]
    for (const { name } of tables) {
      if (name === 'model_calls') continue
      const dump = JSON.stringify(db.sqlite.prepare(`SELECT * FROM "${name}"`).all())
      expect(dump, name).not.toContain('ZEBRA')
    }
    expect(JSON.stringify(logs)).not.toContain('ZEBRA')
    // ledger: one row per model call, purpose + true counts, and the bounded text
    const rows = db.sqlite.prepare('SELECT * FROM model_calls').all() as Record<string, unknown>[]
    expect(rows).toHaveLength(bodies.length)
    expect(JSON.stringify(rows)).toContain('ZEBRA-QUOKKA-7731')
    for (const row of rows) {
      expect(row.purpose).toBe('ask')
      expect(row.outcome).toBe('complete')
      expect(row.request_bytes).toBeGreaterThan(0)
      expect(row.response_bytes).toBeGreaterThan(0)
      expect(Buffer.byteLength(String(row.request_text))).toBeLessThanOrEqual(262_144)
      expect(Buffer.byteLength(String(row.response_text))).toBeLessThanOrEqual(262_144)
    }
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(
      [
        'duration_ms',
        'endpoint',
        'id',
        'outcome',
        'purpose',
        'request_bytes',
        'request_text',
        'request_truncated',
        'response_bytes',
        'response_text',
        'response_truncated',
        'started_at',
      ].sort(),
    )
    // a fresh service (restart) has no memory of it
    const restarted = createAskService({
      provider: provider as never,
      navigationTargets: { appFileUrl: APP_URL, devServerUrl: undefined },
      database: db,
      confirm: async () => true,
      memory: createMemoryGate({ database: db, ledger: createModelCallLedger(db) }),
    })
    const before = bodies.length
    await restarted.start({
      sender: new Sender() as never,
      senderUrl: APP_URL,
      payload: { requestId: '00000000-0000-4000-8000-000000000099', question: 'after restart' },
    })
    expect(bodies[before]).not.toContain('ZEBRA')
  })
})
