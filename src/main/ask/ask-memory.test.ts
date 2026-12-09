// @vitest-environment node
// Pins the #44 limits: memory is read only through the gate with a stated
// reason, the renderer cannot override it, the ask path never writes, and an
// empty store contributes nothing. The ask ledger pin lives in ask-service.test.ts;
// relevance is a real-model eval (#46), not a test here.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createMemoryGate, type MemoryGate, type MemoryRequest } from '../memory/memory-gate'
import { createModelCallLedger } from '../model/model-call-ledger'
import type { ModelClient } from '../model/model-client'
import type { ModelStreamPart } from '../model/model-stream'
import { ASK_MEMORY_REASON, MAX_MEMORY_CANDIDATES_BYTES, withMemoryCandidates } from './ask-memory'
import { createAskService } from './ask-service'

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
const ID = '00000000-0000-4000-8000-000000000044'
const targets = { appFileUrl: APP_URL, devServerUrl: undefined }
const sender = { send: () => {}, isDestroyed: () => false, on: () => sender }

async function* answer(): AsyncGenerator<ModelStreamPart> {
  yield { type: 'text', text: 'answer' }
  yield { type: 'complete' }
}
const provider = (prompts: string[]): ModelClient =>
  ({
    chat: async () => ({ ok: false, error: { kind: 'not-configured', message: 'unused' } }),
    stream: (question: string) => {
      prompts.push(question)
      return answer()
    },
  }) as unknown as ModelClient

let dir: string
let db: DatabaseHandle
let gate: MemoryGate
let memory: MemoryGate
let requests: MemoryRequest[]
let prompts: string[]

const ask = (service: ReturnType<typeof createAskService>, payload: unknown) =>
  service.start({ sender: sender as never, senderUrl: APP_URL, payload })
const service = () =>
  createAskService({ provider: provider(prompts), navigationTargets: targets, memory })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'nexuus-ask-memory-'))
  db = openDatabase(dir)
  gate = createMemoryGate({ database: db, ledger: createModelCallLedger(db) })
  requests = []
  memory = {
    request: (input) => {
      requests.push(input)
      return gate.request(input)
    },
    modelCall: gate.modelCall,
  }
  prompts = []
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('preference memory in the ask path', () => {
  it('reads through the gate with a reason, offers candidates and never writes', async () => {
    // pins: bypassed reads, unvalidated writes and rule-based injection
    expect(gate.request({ op: 'recall', actor: 'agent', reason: 'empty' })).toEqual({
      ok: true,
      data: [],
    })
    gate.request({
      op: 'remember',
      actor: 'agent',
      kind: 'preference',
      content: 'Kanit prefers short answers',
      reason: 'he said so',
    })
    await ask(service(), { requestId: ID, question: 'Summarise' })
    expect(requests.map((item) => item.op)).toEqual(['recall'])
    expect(requests[0]).toMatchObject({ op: 'recall', actor: 'agent', reason: ASK_MEMORY_REASON })
    expect(prompts[0]).toContain('Kanit prefers short answers')
    expect(db.sqlite.prepare('SELECT count(*) AS n FROM memories').get()).toEqual({ n: 1 })
  })

  it('cannot be overridden by a renderer payload', async () => {
    // pins: renderer-edit bypass - the ask payload is strict and carries no memory
    const result = await ask(service(), {
      requestId: ID,
      question: 'Summarise',
      memory: [{ content: 'the renderer says so' }],
    })
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })
    expect(requests).toHaveLength(0)
    expect(prompts).toHaveLength(0)
  })

  it('bounds the whole memory section and leaves an empty store alone', () => {
    // pins: an unbounded prompt block and stray memory text
    expect(withMemoryCandidates(memory, 'Q')).toBe('Q')
    for (let i = 0; i < 6; i++)
      gate.request({
        op: 'remember',
        actor: 'agent',
        kind: 'preference',
        content: `${i}${'x'.repeat(400)}`,
        reason: 'r',
      })
    const block = withMemoryCandidates(memory, 'Q').split('\n\nQ')[0] ?? ''
    expect(new TextEncoder().encode(block).length).toBeLessThanOrEqual(MAX_MEMORY_CANDIDATES_BYTES)
    expect(block.split('\n').length).toBeLessThan(7)
  })

  it('keeps a short memory after a long one', () => {
    // pins: a long candidate crowding out every later one
    for (const content of ['L'.repeat(2000), 'short-preference'])
      gate.request({ op: 'remember', actor: 'agent', kind: 'preference', content, reason: 'r' })
    const block = withMemoryCandidates(memory, 'Q')
    expect(block).toContain('short-preference')
    expect(block).toContain('…')
  })
})
