// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelChatOutcome } from '../../shared/model'
import type { WorkbookDeltaResult, WorkbookRow } from '../../shared/workbook'
import { type DatabaseHandle, openDatabase } from '../database/database'
import {
  beginLocalGenerationCheck,
  deleteSetting,
  SAMPLE_DATA_SETTING_KEY,
  SAMPLE_SOURCE_SETTING_KEY,
  setSetting,
} from '../database/settings-repository'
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
  it('never sends the sample desk or its accompanying real data to the model', async () => {
    const model = fakeModel(ok('Should not run'))
    const sample = input({ sample: true })
    for (const params of [sample, { ...input(), brief: composeBrief(sample) }]) {
      const result = await generateBrief({ ...params, model, knowledge })
      expect(result.narrative).toMatchObject({
        status: 'error',
        call: null,
        manifest: [],
        retryable: false,
      })
    }
    expect(model.chat).not.toHaveBeenCalled()
  })

  it('keeps unproven cached text and seeded items out of a post-clear request and its manifest', async () => {
    const model = fakeModel(ok('A genuine item is waiting.'))
    const receivedAt = NOW - 1000
    const inbox = [
      { id: 'sample-inbox-renewal', title: 'RETAINED-INBOX' },
      { id: 'mail-thread:Sample mail: invoice question', title: 'RETAINED-MAIL' },
      { id: 'real-item', title: 'Sample: my real project' },
    ].map((row) => ({ ...row, body: '', source: 'local', receivedAt, read: false }))
    const original = composeBrief(
      input({
        inbox,
        digest: { day: '2026-03-04', writtenAt: NOW, text: 'RETAINED-DIGEST' },
        commitment: {
          meetingUid: 'RETAINED-UID',
          meetingSummary: 'RETAINED-MEETING',
          meetingStartsAt: NOW,
          openItems: ['RETAINED-PREP'],
          ownerOpenCount: 1,
          tracked: true,
        },
      }),
    )
    const result = await generateBrief({
      ...input({ inbox }),
      brief: {
        ...original,
        narrative: {
          status: 'ok',
          text: 'RETAINED-NARRATIVE',
          manifest: [],
          call: { id: 'prior', purpose: 'brief' },
        },
      },
      model,
      knowledge,
    })
    expect(result).toMatchObject(original)
    expect(model.chat).toHaveBeenCalledOnce()
    expect(model.calls[0]?.prompt).toContain('Sample: my real project')
    expect(model.calls[0]?.prompt).toContain('"unreadCount":1')
    expect(model.calls[0]?.prompt).not.toMatch(
      /RETAINED-|sample-inbox-renewal|Sample mail: invoice question/,
    )
    expect(result.narrative?.manifest).toContain('brief:inbox:item:real-item')
    expect(result.narrative?.manifest.join()).not.toMatch(
      /RETAINED-|sample-inbox-renewal|Sample mail: invoice question/,
    )
  })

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

  it('never sends stale or unverified reads, and allows a fresh live read after clear', async () => {
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ choices: [{ message: { content: 'done' } }] })),
    )
    const send = (localOnly: () => boolean) =>
      generateBrief({ ...input(), localOnly, model: model(fetch), callId: 'call-9' })
    const blocked = async (localOnly: () => boolean) => {
      expect((await send(localOnly)).narrative).toMatchObject({
        cause: 'sample',
        call: null,
        retryable: false,
      })
      expect(fetch).not.toHaveBeenCalled()
      expect(ledgerRow()).toBeUndefined()
    }
    // Sample at capture, after a source read, or only by dispatch.
    setSetting(db, SAMPLE_DATA_SETTING_KEY, '1')
    const startedOnSample = beginLocalGenerationCheck(db)
    deleteSetting(db, SAMPLE_DATA_SETTING_KEY)
    await blocked(startedOnSample)
    const becameSample = beginLocalGenerationCheck(db)
    setSetting(db, SAMPLE_DATA_SETTING_KEY, '1')
    expect(becameSample()).toBe(true)
    deleteSetting(db, SAMPLE_DATA_SETTING_KEY)
    await blocked(becameSample)
    const switchedAfterRead = beginLocalGenerationCheck(db)
    setSetting(db, SAMPLE_DATA_SETTING_KEY, '1')
    await blocked(switchedAfterRead)
    setSetting(db, SAMPLE_DATA_SETTING_KEY, 'unrecognized')
    await blocked(beginLocalGenerationCheck(db))
    deleteSetting(db, SAMPLE_DATA_SETTING_KEY)
    setSetting(db, SAMPLE_SOURCE_SETTING_KEY, 'old sample folder')
    await blocked(beginLocalGenerationCheck(db))
    deleteSetting(db, SAMPLE_SOURCE_SETTING_KEY)
    const unreadable = beginLocalGenerationCheck(db)
    db.sqlite.exec('ALTER TABLE meta RENAME TO unavailable_meta')
    await blocked(unreadable)
    db.sqlite.exec('ALTER TABLE unavailable_meta RENAME TO meta')
    await blocked(unreadable)
    expect((await send(beginLocalGenerationCheck(db))).narrative?.status).toBe('ok')
    expect(fetch).toHaveBeenCalledTimes(1)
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
