// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelChatOutcome } from '../../shared/model'
import type { WorkbookDeltaResult, WorkbookRow } from '../../shared/workbook'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createModelCallLedger } from '../model/model-call-ledger'
import { createModelClient } from '../model/model-client'
import {
  BRIEF_MEMORY_REASON,
  type BriefKnowledge,
  generateBrief,
  readBriefKnowledge,
} from './agent-brief'
import { type ComposeBriefInput, composeBrief } from './compose-brief'

const NOW = 1_772_611_200_000
const row = (id: string, amountCents: string, text = `row ${id}`): WorkbookRow => ({
  id,
  text,
  amountCents,
  updatedAt: '2026-03-03T07:00:00Z',
})
const delta = (): WorkbookDeltaResult => ({
  status: 'ok',
  baselineCapturedAt: NOW - 3_600_000,
  windowCovered: true,
  delta: {
    added: [row('a1', '10')],
    removed: [],
    changed: [{ before: row('c1', '100'), after: row('c1', '350') }],
  },
})
const input = (overrides: Partial<ComposeBriefInput> = {}): ComposeBriefInput => ({
  workbook: { ok: true, result: delta() },
  inbox: [
    {
      id: 'u1',
      title: 'Invoice from a private customer',
      body: 'private',
      source: 'mail',
      receivedAt: NOW,
      read: false,
    },
  ],
  dataSourcePath: 'data',
  now: NOW,
  ...overrides,
})
const knowledge: readonly BriefKnowledge[] = [
  { id: 'm1', kind: 'preference', content: 'Prefers euro amounts' },
]
const ok = (text: string): ModelChatOutcome => ({ ok: true, data: { text, model: 'm' } })
const fakeModel = (outcome: ModelChatOutcome) => {
  const calls: Parameters<ReturnType<typeof createModelClient>['chat']>[0][] = []
  return {
    calls,
    chat: vi.fn(async (request: (typeof calls)[number]) => {
      calls.push(request)
      return outcome
    }),
  }
}

describe('generateBrief', () => {
  it('keeps #36 data, links the call and manifests identifiers only', async () => {
    const model = fakeModel(ok('The invoice and the large change matter.'))
    const brief = await generateBrief({ ...input(), model, knowledge, callId: 'call-1' })
    expect(brief).toMatchObject({
      workbook: composeBrief(input()).workbook,
      inbox: composeBrief(input()).inbox,
    })
    if (brief.narrative?.status !== 'ok') throw new Error('expected a narrative')
    expect(brief.narrative.call).toEqual({ id: 'call-1', purpose: 'brief' })
    expect(brief.narrative.manifest.join('|')).toBe(
      'brief:workbook:ok|brief:workbook:highlight:changed:c1|brief:workbook:highlight:added:a1|brief:inbox:item:u1|brief:memory:m1',
    )
    expect(JSON.stringify(brief.narrative)).not.toMatch(
      /row c1|Invoice from a private customer|Prefers euro amounts/,
    )
    expect(model.calls[0]?.prompt).toContain('Prefers euro amounts')
  })

  it('explains a provider failure and points an unconfigured brief at settings', async () => {
    const provider = await generateBrief({
      ...input(),
      model: fakeModel({ ok: false, error: { kind: 'network', message: 'No network.' } }),
    })
    expect(provider.narrative).toMatchObject({
      status: 'error',
      retryable: true,
      call: { purpose: 'brief' },
    })
    const unconfigured = await generateBrief({
      ...input(),
      model: fakeModel({ ok: false, error: { kind: 'not-configured', message: 'No key.' } }),
    })
    expect(unconfigured.narrative).toMatchObject({ status: 'error', retryable: false, call: null })
  })

  it('treats an empty answer as an error, never empty content', async () => {
    const brief = await generateBrief({ ...input(), model: fakeModel(ok('   ')) })
    expect(brief.narrative).toMatchObject({ status: 'error', retryable: true })
  })

  it('reads knowledge through the #43 gate with a stated reason', () => {
    const data = [{ id: 'm1', kind: 'fact', content: 'x' }]
    const request = vi.fn(() => ({ ok: true as const, data }))
    expect(readBriefKnowledge({ request } as never)).toEqual(data)
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ op: 'recall', actor: 'agent', reason: BRIEF_MEMORY_REASON }),
    )
  })
})

describe('the brief ledger', () => {
  let dir: string
  let db: DatabaseHandle
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agent-brief-ledger-'))
    db = openDatabase(dir)
  })
  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const ledgerRow = () =>
    db.sqlite.prepare('SELECT * FROM model_calls WHERE id = ?').get('call-9') as
      | Record<string, unknown>
      | undefined
  const model = (fetch: typeof globalThis.fetch) =>
    createModelClient({
      readConfig: () => ({ baseUrl: 'https://api.example.test/v1', model: 'm', apiKey: 'k' }),
      fetch,
      timeoutMs: 1000,
      ledger: createModelCallLedger(db),
    })

  it('exists before provider invocation and finalizes byte counts', async () => {
    let during: Record<string, unknown> | undefined
    await generateBrief({
      ...input(),
      callId: 'call-9',
      model: model(async () => {
        during = ledgerRow()
        return new Response(JSON.stringify({ choices: [{ message: { content: 'done' } }] }))
      }),
    })
    expect(during).toMatchObject({
      endpoint: 'https://api.example.test',
      purpose: 'brief',
      outcome: 'in_progress',
      duration_ms: null,
    })
    expect(ledgerRow()).toMatchObject({
      purpose: 'brief',
      outcome: 'complete',
      request_bytes: expect.any(Number),
      response_bytes: 4,
    })
  })

  it('keeps the pre-egress row on failure and stores no prompt or answer text', async () => {
    let during: Record<string, unknown> | undefined
    await generateBrief({
      ...input(),
      callId: 'call-9',
      model: model(async () => {
        during = ledgerRow()
        return new Response('nope', { status: 500 })
      }),
    })
    expect(during).toMatchObject({ purpose: 'brief', outcome: 'in_progress' })
    expect(ledgerRow()).toMatchObject({ purpose: 'brief', outcome: 'error' })
    expect(JSON.stringify(ledgerRow())).not.toMatch(/row c1|nope/)
  })
})
