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
import {
  ASK_MEMORY_REASON,
  MAX_MEMORY_CANDIDATES_BYTES,
  memoryDisplayName,
  withMemoryCandidates,
} from './ask-memory'
import { createAskService } from './ask-service'

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
const ID = '00000000-0000-4000-8000-000000000044'
const targets = { appFileUrl: APP_URL, devServerUrl: undefined }
let sent: unknown[] = []
const sender = {
  send: (_channel: string, payload: unknown) => sent.push(payload),
  isDestroyed: () => false,
  on: () => sender,
}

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

const endSources = (): { name: string }[] | undefined =>
  (
    sent.find((event) => (event as { type?: string }).type === 'end') as {
      sources?: { name: string }[]
    }
  ).sources
const keep = (content: string): string =>
  (
    gate.request({
      op: 'remember',
      actor: 'agent',
      kind: 'preference',
      content,
      reason: 'he said so',
    }) as { data: { id: string } }
  ).data.id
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
  sent = []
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
    expect(withMemoryCandidates(memory, 'Q').text).toBe('Q')
    for (let i = 0; i < 6; i++)
      gate.request({
        op: 'remember',
        actor: 'agent',
        kind: 'preference',
        content: `${i}${'x'.repeat(400)}`,
        reason: 'r',
      })
    const block = withMemoryCandidates(memory, 'Q').text.split('\n\nQ')[0] ?? ''
    expect(new TextEncoder().encode(block).length).toBeLessThanOrEqual(MAX_MEMORY_CANDIDATES_BYTES)
    expect(block.split('\n').length).toBeLessThan(7)
  })

  it('never offers a skill as a memory candidate; only a tool reads it', () => {
    // pins: instructions auto-injected as if they were recalled facts
    gate.request({
      op: 'remember',
      actor: 'agent',
      kind: 'skill',
      content: 'Always do X',
      reason: 'repeated',
    })
    expect(withMemoryCandidates(memory, 'Q').text).toBe('Q')
  })

  it('keeps a short memory after a long one', () => {
    // pins: a long candidate crowding out every later one
    for (const content of ['L'.repeat(2000), 'short-preference'])
      gate.request({ op: 'remember', actor: 'agent', kind: 'preference', content, reason: 'r' })
    const block = withMemoryCandidates(memory, 'Q').text
    expect(block).toContain('short-preference')
    expect(block).toContain('…')
  })

  it('names every memory it offered in the complete sources', async () => {
    // pins: an unnamed memory - an answer built from memory it cannot identify
    keep('Kanit prefers short answers')
    await ask(service(), { requestId: ID, question: 'Summarise' })
    expect(endSources()).toEqual([{ name: 'Kanit prefers short answers' }])
  })

  it('does not apply or name a forgotten memory', async () => {
    // pins: forgotten-memory reuse
    gate.request({
      op: 'forget',
      actor: 'agent',
      id: keep('the meeting is Tuesday'),
      reason: 'no longer true',
    })
    await ask(service(), { requestId: ID, question: 'When is the meeting?' })
    expect(prompts[0]).not.toContain('the meeting is Tuesday')
    expect(endSources()).toEqual([])
  })

  it('bounds a display name by code point and keeps an id discriminator', () => {
    // pins: a surrogate pair split at the bound and two memories collapsing to one name
    expect(memoryDisplayName({ id: '12345678-x', content: 'x'.repeat(200) })).toBe(
      `${'x'.repeat(71)}…12345678`,
    )
    expect(memoryDisplayName({ id: '12345678-x', content: '😀'.repeat(100) })).toBe(
      `${'😀'.repeat(71)}…12345678`,
    )
  })

  it('applies and names the corrected value, never the stale one', async () => {
    // pins: stale-value reuse after a correction
    gate.request({
      op: 'correct',
      actor: 'agent',
      id: keep('the meeting is Tuesday'),
      content: 'the meeting is Wednesday',
      reason: 'he moved it',
    })
    await ask(service(), { requestId: ID, question: 'When is the meeting?' })
    expect(prompts[0]).toContain('the meeting is Wednesday')
    expect(prompts[0]).not.toContain('the meeting is Tuesday')
    expect(endSources()).toEqual([{ name: 'the meeting is Wednesday' }])
  })
})
