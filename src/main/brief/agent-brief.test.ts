// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelChatOutcome } from '../../shared/model'
import type { WorkbookDeltaResult, WorkbookRow } from '../../shared/workbook'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createModelCallLedger } from '../model/model-call-ledger'
import {
  createModelClient,
  DISABLED_MESSAGE,
  INVALID_ENDPOINT_MESSAGE,
  MISSING_KEY_MESSAGE,
  NO_ENDPOINT_MESSAGE,
  UNREADABLE_CONNECTION_MESSAGE,
  UNREADABLE_KEY_MESSAGE,
} from '../model/model-client'
import {
  BRIEF_MEMORY_REASON,
  type BriefKnowledge,
  generateBrief,
  readBriefKnowledge,
} from './agent-brief'
import { type ComposeBriefInput, composeBrief } from './compose-brief'

const NOW = 1_772_611_200_000
const BASELINE_AT = 1_772_524_800_000
const DATA_SOURCE = join('data', 'source')
const row = (id: string, amountCents: string, text = `row ${id}`): WorkbookRow => ({
  id,
  text,
  amountCents,
  updatedAt: '2026-03-03T07:00:00Z',
})
const delta = (): WorkbookDeltaResult => ({
  status: 'ok',
  baselineCapturedAt: BASELINE_AT,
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
      body: 'private body',
      source: 'mail',
      receivedAt: NOW - 1000,
      read: false,
    },
  ],
  dataSourcePath: DATA_SOURCE,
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

describe('generateBrief: the agent authors the narrative', () => {
  it('keeps #36 data and states, links the call, and manifests identifiers only', async () => {
    const model = fakeModel(ok('The invoice matters most; the large change needs a look.'))
    const brief = await generateBrief({ ...input(), model, knowledge, callId: 'call-1' })
    const deterministic = composeBrief(input())

    expect(brief.workbook).toEqual(deterministic.workbook)
    expect(brief.inbox).toEqual(deterministic.inbox)
    expect(brief.narrative).toMatchObject({
      status: 'ok',
      call: { id: 'call-1', purpose: 'brief' },
    })
    if (brief.narrative?.status !== 'ok') throw new Error('expected a narrative')
    expect(brief.narrative.manifest).toEqual([
      'brief:workbook:ok',
      'brief:workbook:highlight:changed:c1',
      'brief:workbook:highlight:added:a1',
      'brief:inbox:item:u1',
      'brief:memory:m1',
    ])
    const visible = JSON.stringify(brief.narrative)
    expect(visible).not.toMatch(/row c1|Invoice from a private customer|Prefers euro amounts/)
    expect(model.calls[0]).toMatchObject({ purpose: 'brief', callId: 'call-1' })
    expect(model.calls[0]?.prompt).toContain('Prefers euro amounts')
  })

  it('puts open commitments in the prompt and the manifest, and leaves settled ones out', async () => {
    const model = fakeModel(ok('Send the invoice still waits on you.'))
    const brief = await generateBrief({
      ...input(),
      model,
      commitments: [
        {
          id: 'c-open',
          text: 'Send the invoice',
          status: 'active',
          createdAt: NOW,
          updatedAt: NOW,
        },
        { id: 'c-done', text: 'Old task', status: 'done', createdAt: NOW, updatedAt: NOW },
      ],
      callId: 'call-2',
    })
    expect(model.calls[0]?.prompt).toContain('Open commitments: Send the invoice')
    expect(model.calls[0]?.prompt).not.toContain('Old task')
    if (brief.narrative?.status !== 'ok') throw new Error('expected a narrative')
    expect(brief.narrative.manifest).toContain('brief:commitment:c-open')
    expect(brief.narrative.manifest).not.toContain('brief:commitment:c-done')
    // An id is provenance in the manifest, never context in the prompt.
    expect(model.calls[0]?.prompt).not.toContain('c-open')
  })

  it('sends the newest 20 commitments and says how many older ones it left out', async () => {
    const many = Array.from({ length: 25 }, (_, n) => ({
      id: `c-${n}`,
      text: `Task ${n}`,
      status: 'active' as const,
      createdAt: NOW,
      updatedAt: NOW,
    }))
    const model = fakeModel(ok('The newest ones matter.'))
    await generateBrief({ ...input(), model, commitments: many, callId: 'call-4' })
    const prompt = model.calls[0]?.prompt ?? ''
    expect(prompt).toContain('Task 24')
    expect(prompt).not.toContain('Task 0')
    expect(prompt).toContain('(5 older not shown)')
  })

  it('tells the brief when commitments could not be read instead of saying none are open', async () => {
    const model = fakeModel(ok('I could not read your commitments.'))
    await generateBrief({
      ...input(),
      model,
      commitmentsError: 'COMMITMENTS_UNAVAILABLE',
      callId: 'call-3',
    })
    expect(model.calls[0]?.prompt).toContain(
      'Open commitments could not be read (COMMITMENTS_UNAVAILABLE)',
    )
    expect(model.calls[0]?.prompt).not.toContain('No open commitments.')
  })

  it.each([
    [
      'a provider failure',
      { ok: false as const, error: { kind: 'network' as const, message: 'No network.' } },
      'brief',
      true,
    ],
    [
      'no configured connection',
      { ok: false as const, error: { kind: 'not-configured' as const, message: 'No key.' } },
      null,
      false,
    ],
  ])('explains %s with the data intact', async (_name, outcome, call, retryable) => {
    const brief = await generateBrief({ ...input(), model: fakeModel(outcome) })
    expect(brief.workbook).toEqual(composeBrief(input()).workbook)
    expect(brief.narrative).toMatchObject({
      status: 'error',
      retryable,
      call: call === null ? null : { purpose: 'brief' },
      manifest: expect.arrayContaining(['brief:workbook:ok', 'brief:inbox:item:u1']),
    })
  })

  it('treats an empty answer as a retryable error, never empty content', async () => {
    const brief = await generateBrief({ ...input(), model: fakeModel(ok('   ')) })
    expect(brief.narrative).toMatchObject({ status: 'error', retryable: true })
  })

  it('reads knowledge through the #43 gate with a stated reason', () => {
    const request = vi.fn(() => ({
      ok: true as const,
      data: [{ id: 'm1', kind: 'fact', content: 'x' }],
    }))
    expect(readBriefKnowledge({ request } as never)).toEqual([
      { id: 'm1', kind: 'fact', content: 'x' },
    ])
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ op: 'recall', actor: 'agent', reason: BRIEF_MEMORY_REASON }),
    )
  })
})

describe('generateBrief: the ledger exists before egress', () => {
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

  it('writes purpose brief before provider invocation and finalizes byte counts', async () => {
    let duringCall: Record<string, unknown> | undefined
    const fetch = vi.fn(async () => {
      duringCall = ledgerRow()
      return new Response(JSON.stringify({ choices: [{ message: { content: 'done' } }] }))
    })
    await generateBrief({ ...input(), model: model(fetch), callId: 'call-9' })

    expect(duringCall).toMatchObject({
      endpoint: 'https://api.example.test',
      purpose: 'brief',
      outcome: 'in_progress',
      duration_ms: null,
    })
    expect(ledgerRow()).toMatchObject({
      purpose: 'brief',
      outcome: 'complete',
      request_bytes: expect.any(Number),
      response_bytes: Buffer.byteLength('done'),
    })
    expect(JSON.stringify(ledgerRow())).not.toContain('Prefers euro')
  })

  it.each([
    ['the AI master switch is off', DISABLED_MESSAGE, 'disabled'],
    ['the saved key cannot be read', UNREADABLE_KEY_MESSAGE, 'unreadable'],
    ['the connection cannot be read', UNREADABLE_CONNECTION_MESSAGE, 'unreadable'],
    ['a key is saved but no endpoint', NO_ENDPOINT_MESSAGE, 'no-endpoint'],
    ['the saved endpoint is unusable', INVALID_ENDPOINT_MESSAGE, 'invalid-endpoint'],
    ['an endpoint is saved but no key', MISSING_KEY_MESSAGE, 'no-key'],
    ['a message this build does not know', 'Something new went wrong.', undefined],
  ])('records why no call was made when %s', async (_name, message, cause) => {
    const brief = await generateBrief({
      ...input(),
      model: fakeModel({ ok: false, error: { kind: 'not-configured', message } }),
    })
    expect(brief.narrative).toMatchObject({ status: 'error', call: null })
    const narrative = brief.narrative
    if (narrative?.status !== 'error') throw new Error('expected a failed narrative')
    expect(narrative.cause).toBe(cause)
  })

  it('keeps the brief row on failure with its request text and no answer text', async () => {
    let duringFailure: Record<string, unknown> | undefined
    const brief = await generateBrief({
      ...input(),
      model: model(async () => {
        duringFailure = ledgerRow()
        return new Response('nope', { status: 500 })
      }),
      callId: 'call-9',
    })
    // The request text is on the row before egress, so it is there while in progress too.
    expect(duringFailure).toMatchObject({
      purpose: 'brief',
      outcome: 'in_progress',
      request_text: expect.stringContaining('row c1'),
    })
    const stored = ledgerRow()
    expect(stored).toMatchObject({ purpose: 'brief', outcome: 'error' })
    expect(String(stored?.request_text)).toContain('row c1')
    expect(stored?.response_text).toBeNull()
    // The provider's error body is a diagnostic, not text of the call.
    expect(JSON.stringify(stored)).not.toContain('nope')
    expect(brief.narrative?.status).toBe('error')
  })
})
