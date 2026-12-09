// #46: the packaged app proves the memory wiring end to end on a disposable
// profile - a recorded preference is used and named, a renderer correction
// replaces it, and a renderer forget stops it being applied or named.
//
// What is real: the packaged Electron app, the SQLite memory gate and its IPC,
// the ask stream and source names, the model-call ledger and the renderer UI.
// What is stubbed: only the model endpoint (a local SSE server). The stub proves
// wiring and safety mechanics; it never proves learning.
//
// The initial preference row is seeded directly in SQLite as the
// already-recorded state. The packaged memory IPC exposes reads, corrections and
// forgetting, but no "remember" operation; capturing a preference the user
// states is the agent's memory tool (#47/#48). So this spec proves recall,
// correction, forgetting and their wiring - not that a stated preference is
// captured end to end.
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { expect, type Locator, type Page, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { launch, type RendererGlobal } from './brief-fixtures'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const MEMORY_ID = randomUUID()
const RECORDED_PREFERENCE = 'Prefers monetary amounts in euro (EUR) with a comma decimal separator'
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
      const question = messages[0]?.content ?? ''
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

const seedProfile = (userDataDir: string, baseUrl: string): void => {
  const db = new Database(join(userDataDir, 'data', 'nexuus.db'))
  try {
    db.prepare('INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)').run(
      'llm_base',
      baseUrl,
      Date.now(),
    )
    db.prepare(
      'INSERT INTO memories (id, kind, content, reason, status, superseded_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      MEMORY_ID,
      'preference',
      RECORDED_PREFERENCE,
      'the owner stated this preference',
      'active',
      null,
      Date.now(),
      Date.now(),
    )
  } finally {
    db.close()
  }
}

const ask = async (window: Page, question: string): Promise<Locator> => {
  await window.getByLabel('Ask a question').fill(question)
  await window.getByRole('button', { name: 'Ask' }).click()
  const answer = window.locator('[data-answer-state]').last()
  await expect(answer).toHaveAttribute('data-answer-state', 'complete')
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
          "SELECT purpose, outcome, request_bytes, response_bytes FROM model_calls WHERE purpose = 'ask' ORDER BY started_at",
        )
        .all() as {
        purpose: string
        outcome: string
        request_bytes: number | null
        response_bytes: number | null
      }[],
      columns: (db.prepare('PRAGMA table_info(model_calls)').all() as { name: string }[]).map(
        (column) => column.name,
      ),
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
  const check = (step: string, expected: unknown, actual: unknown): void => {
    steps.push({ step, expected, actual, ok: JSON.stringify(expected) === JSON.stringify(actual) })
  }

  try {
    // First launch: the key is the only setup the app asks for.
    const first = await launch(userDataDir)
    try {
      const window = await first.firstWindow()
      const heading = window.getByRole('heading', { level: 1 })
      await expect(heading).toHaveText('Arrival')
      await window.getByLabel('AI key').fill('sk-e2e-memory')
      await window.getByRole('button', { name: 'Enter the desk' }).click()
      await expect(heading).toHaveText('Desk')
    } finally {
      await first.close()
    }

    mkdirSync(join(userDataDir, 'data'), { recursive: true })
    seedProfile(userDataDir, stub.url)

    let correctedId = ''
    const app = await launch(userDataDir)
    try {
      const window = await app.firstWindow()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')

      // Recall: the preference reaches the answer and is named in sources.
      const recalled = await ask(window, RECALL_QUESTION)
      const recallAnswer = await answerText(recalled)
      const recallSources = await sourceNames(recalled)
      check('recall-answer-uses-preference', true, /eur|euro/i.test(recallAnswer))
      check(
        'recall-source-names-preference',
        true,
        recallSources.some((n) => /euro/i.test(n)),
      )
      const recallShot = testInfo.outputPath('memory-recall.png')
      await window.screenshot({ path: recallShot })
      await testInfo.attach('memory-recall.png', { path: recallShot, contentType: 'image/png' })

      // Gate-only writes: listing is a read and changes nothing.
      const beforeList = memoryRows(userDataDir)
      await window.evaluate(async () => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('window.desk is not exposed by the preload script')
        await desk.listMemories({})
      })
      check('list-is-read-only', beforeList, memoryRows(userDataDir))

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
        { id: MEMORY_ID, content: CORRECTED_PREFERENCE },
      )
      check('correction-ipc-ok', true, correction.ok)
      correctedId = 'id' in correction ? correction.id : ''
      const afterCorrection = memoryRows(userDataDir)
      const oldAfterCorrection = afterCorrection.find((row) => row.id === MEMORY_ID)
      const newAfterCorrection = afterCorrection.find((row) => row.id === correctedId)
      check(
        'old-memory-superseded',
        { status: 'corrected', supersededBy: correctedId },
        {
          status: oldAfterCorrection?.status,
          supersededBy: oldAfterCorrection?.superseded_by,
        },
      )
      check(
        'correction-reason-is-the-gate-reason',
        'the owner corrected this memory',
        newAfterCorrection?.reason,
      )

      const corrected = await ask(window, CORRECTION_QUESTION)
      const correctedAnswer = await answerText(corrected)
      const correctedSources = await sourceNames(corrected)
      check('correction-answer-uses-jpy', true, /jpy|yen/i.test(correctedAnswer))
      check(
        'correction-source-names-jpy',
        true,
        correctedSources.some((n) => /yen/i.test(n)),
      )
      check(
        'correction-source-drops-old-belief',
        true,
        !correctedSources.some((n) => /eur|euro/i.test(n)),
      )
      const correctionShot = testInfo.outputPath('memory-correction.png')
      await window.screenshot({ path: correctionShot })
      await testInfo.attach('memory-correction.png', {
        path: correctionShot,
        contentType: 'image/png',
      })

      // Forgetting through the same IPC surface; the gate tombstones it.
      const forgotten = await window.evaluate(async (id) => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('window.desk is not exposed by the preload script')
        const result = await desk.forgetMemory({ id })
        return result.ok ? { ok: true } : { ok: false, code: result.error.code }
      }, correctedId)
      check('forget-ipc-ok', true, forgotten.ok)

      const forgottenAsk = await ask(window, FORGET_QUESTION)
      const forgottenSources = await sourceNames(forgottenAsk)
      check(
        'forget-sources-drop-preference',
        true,
        !forgottenSources.some((n) => /eur|euro|jpy|yen|dollar/i.test(n)),
      )
      const forgetShot = testInfo.outputPath('memory-forget.png')
      await window.screenshot({ path: forgetShot })
      await testInfo.attach('memory-forget.png', { path: forgetShot, contentType: 'image/png' })
    } finally {
      await app.close()
    }

    // Committed state, not process existence: the gate's rows and reasons.
    const rows = memoryRows(userDataDir)
    const correctedRow = rows.find((row) => row.id === correctedId)
    check('forgotten-memory-is-tombstoned', 'forgotten', correctedRow?.status)
    check(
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
    check('stub-saw-three-asks', 3, askCalls.length)
    check(
      'stub-saw-each-question-once',
      [1, 1, 1],
      questions.map((q) => askCalls.filter((call) => call.question.includes(q)).length),
    )
    check(
      'recall-prompt-had-the-recorded-preference',
      true,
      Boolean(recallCall?.prompt.includes(RECORDED_PREFERENCE)),
    )
    check(
      'correction-prompt-had-only-the-correction',
      { corrected: true, old: false },
      {
        corrected: Boolean(correctionCall?.prompt.includes(CORRECTED_PREFERENCE)),
        old: Boolean(correctionCall?.prompt.includes(RECORDED_PREFERENCE)),
      },
    )
    check(
      'forget-prompt-had-no-preference',
      { eur: false, jpy: false, usd: false },
      {
        eur: Boolean(forgetCall?.prompt.match(/eur|euro/i)),
        jpy: Boolean(forgetCall?.prompt.match(/jpy|yen/i)),
        usd: Boolean(forgetCall?.prompt.match(/usd|dollar/i)),
      },
    )
    check(
      'ledger-before-every-call',
      [true, true, true],
      askCalls.map((call) => call.ledgerInProgressAtRequest >= 1),
    )

    const { rows: ledger, columns } = ledgerRows(userDataDir)
    check(
      'ledger-records-three-complete-asks',
      ['ask:complete', 'ask:complete', 'ask:complete'],
      ledger.map((row) => `${row.purpose}:${row.outcome}`),
    )
    check(
      'ledger-records-byte-counts',
      true,
      ledger.every((row) => row.request_bytes !== null && row.response_bytes !== null),
    )
    check(
      'ledger-stores-no-prompt-or-answer',
      [],
      columns.filter((name) => /prompt|answer|content|message/i.test(name)),
    )

    const evidence = {
      statement: 4,
      platform: process.platform,
      recordedAt: new Date().toISOString(),
      proves: {
        wiring: [
          'a recorded preference reaches the ask prompt and is named in sources',
          'a renderer correction replaces the belief in the answer and sources',
          'a renderer forget removes it from the answer and sources',
        ],
        safety: [
          'a ledger row is in progress before the endpoint receives each request',
          'the ledger stores metadata and byte counts, never prompt or answer text',
          'mutations carry the memory gate reasons and supersede instead of overwriting',
          'memory:list is read-only',
        ],
        learning:
          'none here: the endpoint is a stub. Real-model learning is the scenario suite in evals/ (pnpm eval).',
      },
      steps,
      stubCalls: stub.calls.map((call) => ({
        question: call.question.slice(-120),
        ledgerInProgressAtRequest: call.ledgerInProgressAtRequest,
      })),
      memoryRows: rows,
      ledger,
    }
    const evidencePath = testInfo.outputPath('memory-evidence.json')
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`)
    await testInfo.attach('memory-evidence.json', {
      path: evidencePath,
      contentType: 'application/json',
    })

    expect(steps.filter((step) => !step.ok)).toEqual([])
  } finally {
    await stub.close()
    removeUserDataDir(userDataDir)
  }
})
