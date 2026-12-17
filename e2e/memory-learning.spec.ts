// #46: the packaged app proves the memory wiring end to end on a disposable
// profile - a recorded preference is used and named, a renderer correction
// replaces it, and a renderer forget stops it being applied or named.
//
// What is real: the packaged Electron app, the SQLite memory gate and its IPC,
// the ask stream and source names, the model-call ledger and the renderer UI.
// What is stubbed: only the model endpoint (a local SSE server). The stub proves
// wiring and safety mechanics; it never proves learning.
//
// The initial preference is seeded by calling the real memory gate directly in
// the test's Node process against the disposable profile, not through packaged
// IPC. Conversation cannot yet capture a stated preference: no app path calls
// the gate's remember operation for it. This pins gate write and packaged recall,
// correction and forgetting, not conversational capture or learning. Real-model
// scenario evaluation requires an owner-configured endpoint; it is not run here.
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { type Locator, type Page, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import * as schema from '../src/main/database/schema'
import { createMemoryGate, type MemoryRecord } from '../src/main/memory/memory-gate'
import { withoutCarriedEvidence } from './ask-helpers'
import { launch, type RendererGlobal } from './brief-fixtures'
import { enterDesk, passLocalProfileGate } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const RECORDED_PREFERENCE = 'Prefers monetary amounts in euro (EUR) with a comma decimal separator'
/** The one AI key this run saves; it must stay out of every stored ledger text. */
const E2E_KEY = 'sk-e2e-memory'
/** The evidence file never carries the key, even from a failing run. */
const redactKey = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value).replaceAll(E2E_KEY, '[redacted]'))
const CORRECTED_PREFERENCE = 'Prefers monetary amounts in Japanese yen (JPY) with no decimals'
const RECALL_QUESTION = 'How should I format a monetary total?'
const CORRECTION_QUESTION = 'How should I format a monetary total now?'
const FORGET_QUESTION = 'How should I format a monetary total after all this?'

interface Step {
  readonly step: string
  readonly expected: unknown
  readonly actual: unknown
  readonly ok: boolean
}

interface StubCall {
  readonly question: string
  readonly prompt: string
  /** Ledger rows already in progress when the request reached the endpoint. */
  readonly ledgerInProgressAtRequest: number
}

const readBody = (request: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => {
      body += chunk
    })
    request.on('end', () => resolve(body))
    request.on('error', reject)
  })

const sse = (value: unknown): string => `data: ${JSON.stringify(value)}\n\n`

const inProgressCalls = (userDataDir: string): number => {
  const db = new Database(join(userDataDir, 'data', 'nexuus.db'), { readonly: true })
  try {
    return (
      db
        .prepare(
          "SELECT count(*) AS n FROM model_calls WHERE purpose = 'ask' AND outcome = 'in_progress'",
        )
        .get() as { n: number }
    ).n
  } finally {
    db.close()
  }
}

const answerFor = (prompt: string): string => {
  const text = prompt.toLowerCase()
  if (text.includes('yen') || text.includes('jpy'))
    return 'Your preference is JPY with no decimals.'
  if (text.includes('euro') || text.includes('eur'))
    return 'Your preference is EUR with a comma decimal separator.'
  if (text.includes('dollar') || text.includes('usd'))
    return 'Your preference is USD with a period.'
  return 'I have no recorded preference to apply.'
}

/** A local OpenAI-compatible SSE stub that records the prompt and the ledger state. */
const startStub = async (userDataDir: string) => {
  const calls: StubCall[] = []
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void readBody(request).then((body) => {
      const parsed = JSON.parse(body) as { messages?: { content?: string }[] }
      const messages = parsed.messages ?? []
      const question = withoutCarriedEvidence(messages[0]?.content ?? '')
      calls.push({
        question,
        prompt: messages.map((message) => message.content ?? '').join('\n'),
        ledgerInProgressAtRequest: inProgressCalls(userDataDir),
      })
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      response.write(sse({ choices: [{ index: 0, delta: { content: answerFor(question) } }] }))
      response.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }))
      response.end('data: [DONE]\n\n')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  return {
    url: `http://127.0.0.1:${port}/v1`,
    calls,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      }),
  }
}

const seedProfile = (userDataDir: string, baseUrl: string) => {
  const db = new Database(join(userDataDir, 'data', 'nexuus.db'))
  try {
    db.prepare('INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)').run(
      'llm_base',
      baseUrl,
      Date.now(),
    )
    const database = { sqlite: db, orm: drizzle(db, { schema }), close: () => db.close() }
    const gate = createMemoryGate({ database })
    const rejected = gate.request({
      op: 'remember',
      actor: 'agent',
      kind: 'preference',
      content: RECORDED_PREFERENCE,
      reason: '',
    })
    const rowsAfterRejected = (
      db.prepare('SELECT count(*) AS n FROM memories').get() as { n: number }
    ).n
    const saved = gate.request({
      op: 'remember',
      actor: 'agent',
      kind: 'preference',
      content: RECORDED_PREFERENCE,
      reason: 'test setup: simulated owner preference',
    })
    return { rejected, rowsAfterRejected, saved }
  } finally {
    db.close()
  }
}

const ask = async (window: Page, question: string): Promise<Locator> => {
  const answerIndex = await window.locator('[data-answer-state]').count()
  await window.getByLabel('Ask a question').fill(question)
  await window.getByRole('button', { name: 'Ask' }).click()
  const answer = window.locator('[data-answer-state]').last()
  await window.locator('[data-answer-state="complete"]').nth(answerIndex).waitFor()
  return answer
}

const answerText = async (answer: Locator): Promise<string> =>
  (await answer.locator('p').first().textContent()) ?? ''

const sourceNames = (answer: Locator): Promise<string[]> =>
  answer.locator('ul li').allTextContents()

const memoryRows = (userDataDir: string) => {
  const db = new Database(join(userDataDir, 'data', 'nexuus.db'), { readonly: true })
  try {
    return db
      .prepare(
        'SELECT id, content, status, reason, superseded_by FROM memories ORDER BY created_at',
      )
      .all() as {
      id: string
      content: string
      status: string
      reason: string
      superseded_by: string | null
    }[]
  } finally {
    db.close()
  }
}

const ledgerRows = (userDataDir: string) => {
  const db = new Database(join(userDataDir, 'data', 'nexuus.db'), { readonly: true })
  try {
    return {
      rows: db
        .prepare(
          "SELECT purpose, outcome, request_bytes, response_bytes, request_text, response_text FROM model_calls WHERE purpose = 'ask' ORDER BY started_at",
        )
        .all() as {
        purpose: string
        outcome: string
        request_bytes: number | null
        response_bytes: number | null
        request_text: string | null
        response_text: string | null
      }[],
      columns: (db.prepare('PRAGMA table_info(model_calls)').all() as { name: string }[]).map(
        (column) => column.name,
      ),
      // Every kept text, whatever the purpose, for the no-key boundary.
      texts: db.prepare('SELECT request_text, response_text FROM model_calls').all() as {
        request_text: string | null
        response_text: string | null
      }[],
    }
  } finally {
    db.close()
  }
}

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('packaged memory: recall names a preference, correction replaces it, forgetting drops it', async ({}, testInfo) => {
  const userDataDir = makeUserDataDir()
  const stub = await startStub(userDataDir)
  const steps: Step[] = []

  try {
    // First launch: the key is the only setup the app asks for.
    const first = await launch(userDataDir)
    try {
      const window = await first.firstWindow()
      await enterDesk(window, E2E_KEY)
      await window.getByRole('heading', { name: 'Desk', level: 1 }).waitFor()
    } finally {
      await first.close()
    }

    mkdirSync(join(userDataDir, 'data'), { recursive: true })
    const setup = seedProfile(userDataDir, stub.url)
    const seeded = setup.saved
    const seedRecord =
      seeded.ok && !Array.isArray(seeded.data) ? (seeded.data as MemoryRecord) : undefined
    const memoryId = seedRecord?.id ?? ''

    let correctedId = ''
    const app = await launch(userDataDir)
    try {
      const window = await app.firstWindow()
      await passLocalProfileGate(window)
      await window.getByRole('heading', { name: 'Desk', level: 1 }).waitFor()
      // Each log is paired with a screenshot of the app at the time of the check;
      // database and endpoint values are observed by the test, not in the image.
      const check = async (step: string, expected: unknown, actual: unknown): Promise<void> => {
        const result = {
          step,
          expected,
          actual,
          ok: JSON.stringify(expected) === JSON.stringify(actual),
        }
        steps.push(result)
        const shot = testInfo.outputPath(`${step}.png`)
        const log = testInfo.outputPath(`${step}.json`)
        await window.screenshot({ path: shot })
        writeFileSync(log, `${JSON.stringify(redactKey(result), null, 2)}\n`)
        await testInfo.attach(`${step}.png`, { path: shot, contentType: 'image/png' })
        await testInfo.attach(`${step}.json`, { path: log, contentType: 'application/json' })
      }
      await check(
        'gate-rejects-missing-reason',
        { code: 'REASON_REQUIRED', rows: 0 },
        {
          code: setup.rejected.ok ? null : setup.rejected.error.code,
          rows: setup.rowsAfterRejected,
        },
      )
      await check(
        'gate-seeded-preference',
        {
          ok: true,
          content: RECORDED_PREFERENCE,
          reason: 'test setup: simulated owner preference',
        },
        seedRecord
          ? { ok: true, content: seedRecord.content, reason: seedRecord.reason }
          : { ok: false },
      )
      if (!memoryId) throw new Error('Memory gate rejected the seeded preference')

      // Recall: the preference reaches the answer and is named in sources.
      const recalled = await ask(window, RECALL_QUESTION)
      const recallAnswer = await answerText(recalled)
      const recallSources = await sourceNames(recalled)
      await check(
        'recall-answer-uses-preference',
        'Your preference is EUR with a comma decimal separator.',
        recallAnswer,
      )
      await check(
        'recall-source-names-preference',
        [RECORDED_PREFERENCE],
        recallSources.filter((n) => /euro/i.test(n)),
      )

      // Gate-only writes: listing is a read and changes nothing.
      const beforeList = memoryRows(userDataDir)
      await window.evaluate(async () => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('window.desk is not exposed by the preload script')
        await desk.listMemories({})
      })
      await check('list-is-read-only', beforeList, memoryRows(userDataDir))

      // Correction through the real renderer IPC; the gate applies it.
      const correction = await window.evaluate(
        async ({ id, content }) => {
          const desk = (globalThis as RendererGlobal).desk
          if (!desk) throw new Error('window.desk is not exposed by the preload script')
          const result = await desk.correctMemory({ id, content })
          return result.ok
            ? { ok: true, id: result.data.id }
            : { ok: false, code: result.error.code }
        },
        { id: memoryId, content: CORRECTED_PREFERENCE },
      )
      await check('correction-ipc-ok', true, correction.ok)
      correctedId = 'id' in correction ? correction.id : ''
      const afterCorrection = memoryRows(userDataDir)
      const oldAfterCorrection = afterCorrection.find((row) => row.id === memoryId)
      const newAfterCorrection = afterCorrection.find((row) => row.id === correctedId)
      await check(
        'old-memory-superseded',
        { status: 'corrected', supersededBy: correctedId },
        {
          status: oldAfterCorrection?.status,
          supersededBy: oldAfterCorrection?.superseded_by,
        },
      )
      await check(
        'correction-reason-is-the-gate-reason',
        'the owner corrected this memory',
        newAfterCorrection?.reason,
      )

      const corrected = await ask(window, CORRECTION_QUESTION)
      const correctedAnswer = await answerText(corrected)
      const correctedSources = await sourceNames(corrected)
      await check(
        'correction-answer-uses-jpy',
        'Your preference is JPY with no decimals.',
        correctedAnswer,
      )
      await check(
        'correction-source-names-jpy',
        [CORRECTED_PREFERENCE],
        correctedSources.filter((n) => /yen/i.test(n)),
      )
      await check(
        'correction-source-drops-old-belief',
        true,
        !correctedSources.some((n) => /eur|euro/i.test(n)),
      )

      // Forgetting through the same IPC surface; the gate tombstones it.
      const forgotten = await window.evaluate(async (id) => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('window.desk is not exposed by the preload script')
        const result = await desk.forgetMemory({ id })
        return result.ok ? { ok: true } : { ok: false, code: result.error.code }
      }, correctedId)
      await check('forget-ipc-ok', true, forgotten.ok)

      const forgottenAsk = await ask(window, FORGET_QUESTION)
      const forgottenSources = await sourceNames(forgottenAsk)
      await check(
        'forget-sources-drop-preference',
        true,
        !forgottenSources.some((n) => /eur|euro|jpy|yen|dollar/i.test(n)),
      )
      await check(
        'forget-answer-does-not-apply-preference',
        'I have no recorded preference to apply.',
        await answerText(forgottenAsk),
      )

      // Committed state, not process existence: the gate's rows and reasons.
      const rows = memoryRows(userDataDir)
      const correctedRow = rows.find((row) => row.id === correctedId)
      await check('forgotten-memory-is-tombstoned', 'forgotten', correctedRow?.status)
      await check(
        'forget-reason-is-the-gate-reason',
        'the owner asked me to forget this memory',
        correctedRow?.reason,
      )

      // The stub saw exactly three asks, each after its ledger row existed.
      const questions = [RECALL_QUESTION, CORRECTION_QUESTION, FORGET_QUESTION]
      const askCalls = stub.calls.filter((call) => questions.some((q) => call.question.includes(q)))
      const recallCall = askCalls.find((call) => call.question.includes(RECALL_QUESTION))
      const correctionCall = askCalls.find((call) => call.question.includes(CORRECTION_QUESTION))
      const forgetCall = askCalls.find((call) => call.question.includes(FORGET_QUESTION))
      await check('stub-saw-three-asks', 3, askCalls.length)
      await check(
        'stub-saw-each-question-once',
        [1, 1, 1],
        questions.map((q) => askCalls.filter((call) => call.question.includes(q)).length),
      )
      await check(
        'recall-prompt-had-the-recorded-preference',
        true,
        Boolean(recallCall?.prompt.includes(RECORDED_PREFERENCE)),
      )
      await check(
        'correction-prompt-had-only-the-correction',
        { corrected: true, old: false },
        {
          corrected: Boolean(correctionCall?.prompt.includes(CORRECTED_PREFERENCE)),
          old: Boolean(correctionCall?.prompt.includes(RECORDED_PREFERENCE)),
        },
      )
      await check(
        'forget-prompt-had-no-preference',
        { eur: false, jpy: false, usd: false },
        {
          eur: Boolean(forgetCall?.prompt.match(/eur|euro/i)),
          jpy: Boolean(forgetCall?.prompt.match(/jpy|yen/i)),
          usd: Boolean(forgetCall?.prompt.match(/usd|dollar/i)),
        },
      )
      await check(
        'ledger-before-every-ask',
        [true, true, true],
        askCalls.map((call) => call.ledgerInProgressAtRequest >= 1),
      )

      const { rows: ledger, columns, texts } = ledgerRows(userDataDir)
      await check(
        'ledger-records-three-complete-asks',
        ['ask:complete', 'ask:complete', 'ask:complete'],
        ledger.map((row) => `${row.purpose}:${row.outcome}`),
      )
      await check(
        'ledger-records-byte-counts',
        true,
        ledger.every((row) => row.request_bytes !== null && row.response_bytes !== null),
      )
      // The ledger keeps the call's text by design (bounded). These guard the schema
      // (the exact columns, no credential-named column) and the values (no saved API
      // key in any kept text). This spec sends no OpenCode session header; that
      // header's absence from stored text is pinned in model-accounting.test.ts.
      await check(
        'ledger-columns-are-the-bounded-text-set',
        [
          'id',
          'endpoint',
          'started_at',
          'purpose',
          'duration_ms',
          'outcome',
          'request_bytes',
          'response_bytes',
          'request_text',
          'response_text',
          'request_truncated',
          'response_truncated',
        ],
        columns,
      )
      await check(
        'ledger-has-no-secret-named-columns',
        [],
        columns.filter((name) =>
          /key|secret|token|auth|header|credential|password|url/i.test(name),
        ),
      )
      await check(
        'ledger-text-holds-no-key',
        true,
        texts.every(
          (row) =>
            ![row.request_text, row.response_text].some((text) => (text ?? '').includes(E2E_KEY)),
        ),
      )

      const evidence = {
        statement: 4,
        platform: process.platform,
        recordedAt: new Date().toISOString(),
        setup: { gateSeededPreference: RECORDED_PREFERENCE, endpoint: 'local stub' },
        steps,
        stubCalls: stub.calls.map((call) => ({
          question: call.question.slice(-120),
          ledgerInProgressAtRequest: call.ledgerInProgressAtRequest,
        })),
        memoryRows: rows,
        ledger,
      }
      const evidencePath = testInfo.outputPath('memory-evidence.json')
      writeFileSync(evidencePath, `${JSON.stringify(redactKey(evidence), null, 2)}\n`)
      await testInfo.attach('memory-evidence.json', {
        path: evidencePath,
        contentType: 'application/json',
      })

      const failures = steps.filter((step) => !step.ok)
      if (failures.length) throw new Error(`Failed assertions: ${JSON.stringify(failures)}`)
    } finally {
      await app.close()
    }
  } finally {
    await stub.close()
    removeUserDataDir(userDataDir)
  }
})
