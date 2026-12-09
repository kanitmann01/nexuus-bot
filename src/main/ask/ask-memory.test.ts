// @vitest-environment node
// Pins the #44 limits: memory is read only through the gate with a stated
// reason, the renderer cannot override it, the ask path never writes, and the
// ledger row exists before egress with metadata only. Relevance is an eval.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createMemoryGate, type MemoryGate, type MemoryRequest } from '../memory/memory-gate'
import { createModelCallLedger } from '../model/model-call-ledger'
import { createModelClient, type ModelClient } from '../model/model-client'
import type { ModelStreamPart } from '../model/model-stream'
import { ASK_MEMORY_REASON } from './ask-memory'
import { createAskService } from './ask-service'

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
const REQUEST_ID = '00000000-0000-4000-8000-000000000044'
const navigationTargets = { appFileUrl: APP_URL, devServerUrl: undefined }
const sender = {
  sent: [] as unknown[],
  send(_channel: string, event: unknown) {
    this.sent.push(event)
  },
  isDestroyed: () => false,
  getURL: () => APP_URL,
  on() {
    return this
  },
}

const fakeProvider = (prompts: string[]): ModelClient =>
  ({
    chat: async () => ({ ok: false, error: { kind: 'not-configured', message: 'unused' } }),
    stream: (question: string) => {
      prompts.push(question)
      return (async function* (): AsyncGenerator<ModelStreamPart> {
        yield { type: 'text', text: 'answer' }
        yield { type: 'complete' }
      })()
    },
  }) as unknown as ModelClient

let directory: string
let db: DatabaseHandle
let gate: MemoryGate
let memory: MemoryGate
let requests: MemoryRequest[]
let prompts: string[]

const ask = (service: ReturnType<typeof createAskService>, payload: unknown) =>
  service.start({ sender: sender as never, senderUrl: APP_URL, payload })
const service = () =>
  createAskService({ provider: fakeProvider(prompts), navigationTargets, memory })
const rows = (): number =>
  (db.sqlite.prepare('SELECT count(*) AS n FROM memories').get() as { n: number }).n

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'nexuus-ask-memory-'))
  db = openDatabase(directory)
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
  rmSync(directory, { recursive: true, force: true })
})

describe('preference memory in the ask path', () => {
  it('reads only through the gate with a stated reason, and offers candidates', async () => {
    // pins: bypassed reads, unvalidated writes and stray-message contamination
    await ask(service(), { requestId: REQUEST_ID, question: 'Summarise the inbox' })
    expect(prompts[0]).toBe('Summarise the inbox')
    gate.request({
      op: 'remember',
      actor: 'agent',
      kind: 'preference',
      content: 'Kanit prefers short answers',
      reason: 'he said so',
    })
    await ask(service(), { requestId: REQUEST_ID, question: 'Summarise the inbox' })
    expect(requests.map((item) => item.op)).toEqual(['recall', 'recall'])
    expect(requests[0]).toMatchObject({ op: 'recall', actor: 'agent', reason: ASK_MEMORY_REASON })
    expect(ASK_MEMORY_REASON.trim().length).toBeGreaterThan(0)
    expect(prompts[1]).toContain('Kanit prefers short answers')
    expect(rows()).toBe(1)
  })

  it('cannot be overridden by a renderer payload', async () => {
    // pins: renderer-edit bypass - the ask payload is strict and carries no memory
    const result = await ask(service(), {
      requestId: REQUEST_ID,
      question: 'Summarise the inbox',
      memory: [{ content: 'the renderer says so' }],
    })
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })
    expect(requests).toHaveLength(0)
    expect(prompts).toHaveLength(0)
  })

  it('puts the ledger row first and stores no prompt or answer', async () => {
    // pins: unlogged calls and prompt-text retention
    const seen: unknown[] = []
    const fetch = async () => {
      seen.push(
        db.sqlite
          .prepare("SELECT count(*) AS n FROM model_calls WHERE outcome = 'in_progress'")
          .get(),
      )
      const frame = {
        choices: [{ index: 0, delta: { content: 'ANSWER-SENTINEL' }, finish_reason: 'stop' }],
      }
      return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }
    const model = createModelClient({
      readConfig: () => ({ baseUrl: 'https://llm.example/v1', model: 'm', apiKey: 'sk-key' }),
      fetch: fetch as unknown as typeof fetch,
      timeoutMs: 5_000,
      ledger: createModelCallLedger(db),
    })
    await ask(createAskService({ provider: model, navigationTargets, memory }), {
      requestId: REQUEST_ID,
      question: 'PROMPT-SENTINEL',
    })
    expect(seen).toEqual([{ n: 1 }])
    const row = db.sqlite.prepare('SELECT * FROM model_calls').get()
    expect(row).toMatchObject({ purpose: 'ask', outcome: 'complete' })
    expect(JSON.stringify(row)).not.toContain('SENTINEL')
  })
})
