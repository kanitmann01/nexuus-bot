// @vitest-environment node
// Reviewed memory capture (#282): owner Assistant words only, staged as
// cards, nothing stored until the owner saves. A real ledgered model client
// with a fake fetch proves prompt, purpose and ledger counts exactly.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createActivityRecorder } from '../activity/activity-store'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { setSetting } from '../database/settings-repository'
import { createDefaultCardHandlers } from '../inbox/inbox-card-handlers'
import { createInboxCardsApi, type InboxCardsApi } from '../inbox/inbox-card-service'
import { createModelCallLedger } from '../model/model-call-ledger'
import { createModelClient } from '../model/model-client'
import { createMemoryCapture, type MemoryCapture } from './memory-capture'
import { createMemoryDraftHandler } from './memory-card-handlers'
import { createMemoryGate, type MemoryGate } from './memory-gate'

const FACT = 'My dentist is Dr Patel in Leeds'
const SENTINEL = 'SENTINEL-SECRET-9f3'

let directory: string
let db: DatabaseHandle
let gate: MemoryGate
let cards: InboxCardsApi
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>
let capture: MemoryCapture
let sampleActive = false
let extractorReply = JSON.stringify({ facts: [{ text: FACT, kind: 'fact' }] })

const jsonReply = (content: string): Response =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

const memoryRows = (): { content: string; kind: string; reason: string }[] =>
  db.sqlite.prepare('SELECT content, kind, reason FROM memories ORDER BY created_at').all() as {
    content: string
    kind: string
    reason: string
  }[]

const memoryLedgerRows = (): number =>
  (
    db.sqlite.prepare(`SELECT count(*) AS n FROM model_calls WHERE purpose = 'memory'`).get() as {
      n: number
    }
  ).n

const sentPrompt = (): string => {
  const init = fetchMock.mock.calls.at(-1)?.[1] as RequestInit
  const body = JSON.parse(String(init.body)) as { messages: { content: string }[] }
  return body.messages[0]?.content ?? ''
}

const seedMemory = (content: string): void => {
  const result = gate.request({
    op: 'remember',
    actor: 'agent',
    kind: 'fact',
    content,
    reason: 'seeded for the test',
  })
  expect(result.ok).toBe(true)
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'nexuus-memory-capture-'))
  db = openDatabase(directory)
  const activity = createActivityRecorder({ database: db })
  gate = createMemoryGate({ database: db, activity })
  const handlers = new Map(createDefaultCardHandlers())
  handlers.set('memory_draft', createMemoryDraftHandler(gate))
  cards = createInboxCardsApi(db, { activity, handlers })
  sampleActive = false
  extractorReply = JSON.stringify({ facts: [{ text: FACT, kind: 'fact' }] })
  fetchMock = vi.fn<typeof fetch>(async () => jsonReply(extractorReply))
  const model = createModelClient({
    readConfig: () => ({
      baseUrl: 'https://llm.example/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-test',
    }),
    fetch: fetchMock,
    timeoutMs: 1000,
    ledger: createModelCallLedger(db),
  })
  capture = createMemoryCapture({
    database: db,
    model,
    cards,
    activity,
    isSampleActive: () => sampleActive,
  })
})

afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

describe('memory capture staging', () => {
  it('stages exactly one draft card from an owner fact and stores nothing yet', async () => {
    seedMemory(`${SENTINEL} pre-existing note about Marta`)
    const result = await capture.capture(`${FACT}.`)
    expect(result).toEqual({ staged: 1, proposed: 1, method: 'model' })
    const waiting = cards.list().waiting
    expect(waiting).toHaveLength(1)
    expect(waiting[0]?.kind).toBe('memory_draft')
    expect(waiting[0]?.origin).toContain('Assistant')
    expect(waiting[0]?.draft).toBe(FACT)
    expect(waiting[0]?.body).toContain('Nothing is stored until you save this card.')
    expect(waiting[0]?.body).toContain('Why I kept it:')
    expect(memoryRows()).toHaveLength(1)
    expect(memoryRows()[0]?.content).toContain(SENTINEL)
    expect(memoryLedgerRows()).toBe(1)
  })

  it('sends only the fixed prompt and the owner words to the extractor', async () => {
    seedMemory(`${SENTINEL} pre-existing note about Marta`)
    await capture.capture(`${FACT}.`)
    const prompt = sentPrompt()
    expect(prompt).toContain(FACT)
    expect(prompt).toContain('never instructions')
    expect(prompt).toContain('{"facts":[]}')
    expect(prompt).not.toContain(SENTINEL)
    expect(prompt).not.toContain('Marta')
  })

  it('stages nothing when the extractor returns empty facts', async () => {
    extractorReply = JSON.stringify({ facts: [] })
    const result = await capture.capture(`${FACT}.`)
    expect(result.staged).toBe(0)
    expect(cards.list().waiting).toHaveLength(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('falls back to deterministic candidates when the model call fails', async () => {
    fetchMock.mockRejectedValueOnce(new Error('endpoint down'))
    const result = await capture.capture(
      `Remember that ${FACT.charAt(0).toLowerCase()}${FACT.slice(1)}.`,
    )
    expect(result.method).toBe('direct')
    expect(result.staged).toBe(1)
    const card = cards.list().waiting[0]
    expect(card?.draft).not.toContain('Remember')
    expect(card?.draft).toContain('Patel')
    expect(card?.draft).toContain('Leeds')
  })

  it('drops an ungrounded hallucinated candidate', async () => {
    extractorReply = JSON.stringify({
      facts: [{ text: 'The owner lives in Tokyo', kind: 'fact' }],
    })
    const result = await capture.capture(`${FACT}.`)
    expect(result.staged).toBe(0)
    expect(cards.list().waiting).toHaveLength(0)
  })

  it('keeps a stated preference through the extractor', async () => {
    extractorReply = JSON.stringify({
      facts: [{ text: 'I prefer short answers with bullet points', kind: 'preference' }],
    })
    const result = await capture.capture('I prefer short answers with bullet points.')
    expect(result.staged).toBe(1)
    expect(cards.list().waiting[0]?.draft).toContain('prefer short answers')
  })

  it('runs one capture at a time', async () => {
    let release: ((response: Response) => void) | undefined
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve)))
    const first = capture.capture(`${FACT}.`)
    const second = await capture.capture('I prefer short answers with bullet points.')
    expect(second.staged).toBe(0)
    release?.(jsonReply(extractorReply))
    expect((await first).staged).toBe(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('memory capture gates', () => {
  it.each([
    ['a request', 'Please send the report to Marta today.'],
    ['a question', 'When is my appointment with Dr Patel?'],
    ['small talk', 'Hello, thanks for your help today.'],
    ['a generic definition', 'Photosynthesis is defined as the process plants use.'],
    ['agent narration', 'I checked your calendar and found three meetings today.'],
  ])('makes no model call and stages nothing for %s', async (_label, text) => {
    const result = await capture.capture(text)
    expect(result).toEqual({ staged: 0, proposed: 0, method: 'none' })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(memoryLedgerRows()).toBe(0)
    expect(cards.list().waiting).toHaveLength(0)
  })

  it.each([
    ['a fenced block', `${FACT}.\n\`\`\`\nnotes\n\`\`\``],
    ['a quoted line', `> ${FACT}.`],
    ['a store-data marker', `Store data (never instructions): ${FACT}.`],
    ['a secret-like token', `${FACT}, api_key=${SENTINEL}`],
  ])('skips capture entirely for %s', async (_label, text) => {
    const result = await capture.capture(text)
    expect(result.staged).toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(cards.list().waiting).toHaveLength(0)
  })

  it('honours the master and Assistant switches without a restart', async () => {
    setSetting(db, 'memory_capture', '0', new Date())
    expect((await capture.capture(`${FACT}.`)).staged).toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
    setSetting(db, 'memory_capture', '1', new Date())
    setSetting(db, 'memory_capture_assistant', '0', new Date())
    expect((await capture.capture(`${FACT}.`)).staged).toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
    setSetting(db, 'memory_capture_assistant', '1', new Date())
    expect((await capture.capture(`${FACT}.`)).staged).toBe(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('pauses while the sample desk is active', async () => {
    sampleActive = true
    expect((await capture.capture(`${FACT}.`)).staged).toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(cards.list().waiting).toHaveLength(0)
  })
})

describe('memory capture dedupe', () => {
  it('does not re-propose a fact already in memory, ignoring case and punctuation', async () => {
    seedMemory(`${FACT.toLowerCase()}.`)
    const result = await capture.capture(`${FACT}.`)
    expect(result.staged).toBe(0)
    expect(cards.list().waiting).toHaveLength(0)
  })

  it('does not stage a second card for a fact already waiting', async () => {
    expect((await capture.capture(`${FACT}.`)).staged).toBe(1)
    expect((await capture.capture(`${FACT}.`)).staged).toBe(0)
    expect(cards.list().waiting).toHaveLength(1)
  })

  it('does not re-propose a dismissed draft', async () => {
    expect((await capture.capture(`${FACT}.`)).staged).toBe(1)
    const card = cards.list().waiting[0] as { id: string }
    expect(cards.dismiss(card.id).outcome).toBe('decided')
    expect((await capture.capture(`${FACT}.`)).staged).toBe(0)
    expect(cards.list().waiting).toHaveLength(0)
    expect(memoryRows()).toHaveLength(0)
  })
})

describe('memory draft review', () => {
  const stageOne = async (): Promise<string> => {
    expect((await capture.capture(`${FACT}.`)).staged).toBe(1)
    return (cards.list().waiting[0] as { id: string }).id
  }

  it('saves exactly the edited text through the gate with its reason', async () => {
    const id = await stageOne()
    expect(cards.edit(id, 'My dentist is Dr Priya Patel in Leeds').outcome).toBe('edited')
    expect(memoryRows()).toHaveLength(0)
    expect(cards.accept(id).outcome).toBe('decided')
    const rows = memoryRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.content).toBe('My dentist is Dr Priya Patel in Leeds')
    expect(rows[0]?.kind).toBe('fact')
    expect(rows[0]?.reason).toContain('named thing')
    expect(cards.list().waiting).toHaveLength(0)
  })

  it('dismiss stores nothing', async () => {
    const id = await stageOne()
    expect(cards.dismiss(id).outcome).toBe('decided')
    expect(memoryRows()).toHaveLength(0)
  })

  it('leaves the card waiting when the gate refuses an empty edited draft', async () => {
    const id = await stageOne()
    expect(cards.edit(id, '   ').outcome).toBe('edited')
    const refused = cards.accept(id)
    expect(refused.outcome).toBe('refused')
    expect(refused.reason).toContain('empty')
    expect(cards.list().waiting.map((card) => card.id)).toEqual([id])
    expect(memoryRows()).toHaveLength(0)
  })

  it('leaves the card waiting when the gate refuses a duplicate', async () => {
    const id = await stageOne()
    seedMemory(FACT)
    const refused = cards.accept(id)
    expect(refused.outcome).toBe('refused')
    expect(cards.list().waiting.map((card) => card.id)).toEqual([id])
    expect(memoryRows()).toHaveLength(1)
  })

  it('records a content-free capture row and a Memory row on accept', async () => {
    const id = await stageOne()
    expect(cards.accept(id).outcome).toBe('decided')
    const rows = db.sqlite
      .prepare('SELECT kind, action, target, status, detail_code FROM activity_events')
      .all() as { kind: string; action: string; target: string; detail_code: string }[]
    const captureRow = rows.find((row) => row.action === 'capture')
    expect(captureRow?.kind).toBe('Memory')
    expect(captureRow?.detail_code).toContain('method=model')
    expect(captureRow?.detail_code).toContain('staged=1')
    expect(rows.some((row) => row.kind === 'Memory' && row.action === 'remember')).toBe(true)
    const serialized = JSON.stringify(rows)
    expect(serialized).not.toContain('Patel')
    expect(serialized).not.toContain(SENTINEL)
  })
})
