// Statement 6, proven in the packaged app: the workbook, calendar and mail
// inform each other in one view, a question asked in that view is answered from
// those sources, and one unavailable source is labelled instead of hiding the
// others.
//
// What is real: the packaged Electron app, the disposable profile, the real
// workbook delta and snapshot store, the real calendar file reader, the real
// inbox table, the combined view over `work-view:get`, the ask path over
// `ask:start`, and the renderer that shows all of it.
// What is stubbed: only the model endpoint. A local OpenAI-compatible SSE stub
// answers from the prompt it actually received, so an answer can only name a
// source the app really sent it.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { basename, join } from 'node:path'
import { type ElectronApplication, expect, type Page, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { launch } from './brief-fixtures'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const CSV_HEADER = 'id,text,amount_cents,updated_at'
/** v1 is read at the first launch, so the desk records a baseline. */
const WORKBOOK_V1 = [CSV_HEADER, 'e2e-a,Baseline row,1000,2026-03-01T00:00:00Z', ''].join('\n')
/** v2 adds one row, so the second launch has a real workbook entry to show. */
const WORKBOOK_V2 = [
  CSV_HEADER,
  'e2e-a,Baseline row,1000,2026-03-01T00:00:00Z',
  'e2e-b,Acme renewal invoice,1250,2026-03-02T00:00:00Z',
  '',
].join('\n')
const WORKBOOK_ROW_TEXT = 'Acme renewal invoice'
const EVENT_SUMMARY = 'Acme renewal review'
const MAIL_TITLE = 'Acme renewal mail'
const MAIL_BODY = 'The client asks about the Acme renewal.'
/** One subject the three sources all speak about, so the view can be judged on meaning. */
const SHARED_SUBJECT = 'Acme renewal'

interface Step {
  readonly step: string
  readonly expected: unknown
  readonly actual: unknown
  readonly ok: boolean
}

interface Statement6Log {
  readonly statement: number
  readonly platform: string
  readonly arch: string
  readonly recordedAt: string
  readonly real: readonly string[]
  readonly stubbed: readonly string[]
  readonly steps: readonly Step[]
  readonly modelCalls: number
  readonly sourceNames: {
    readonly view: readonly string[]
    readonly ask: readonly string[]
  }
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

/** The model's answer is built only from the entries the app actually sent. */
const answerFor = (prompt: string): string => {
  const found = [
    prompt.includes(WORKBOOK_ROW_TEXT) ? `workbook: ${WORKBOOK_ROW_TEXT}` : null,
    prompt.includes(EVENT_SUMMARY) ? `calendar: ${EVENT_SUMMARY}` : null,
    prompt.includes(MAIL_TITLE) ? `mail: ${MAIL_TITLE}` : null,
  ].filter((line): line is string => line !== null)
  return found.length ? `${SHARED_SUBJECT}: ${found.join('; ')}.` : 'Nothing was read.'
}

interface ModelStub {
  readonly url: string
  /** Every prompt the app sent, in call order. */
  readonly prompts: string[]
  close: () => Promise<void>
}

/**
 * An OpenAI-compatible SSE stub. It records the full prompt, answers from the
 * entries it finds there, and streams the answer to completion.
 */
const startModelStub = async (): Promise<ModelStub> => {
  const prompts: string[] = []
  const answer = (res: ServerResponse, prompt: string): void => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    res.write(sse({ choices: [{ index: 0, delta: { content: answerFor(prompt) } }] }))
    res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }))
    res.end('data: [DONE]\n\n')
  }
  const server = createServer((request, response) => {
    void readBody(request)
      .then((body) => {
        const parsed = JSON.parse(body) as { messages?: { content?: string }[] }
        const prompt = (parsed.messages ?? []).map((message) => message.content ?? '').join('\n')
        prompts.push(prompt)
        answer(response, prompt)
      })
      // A malformed request must fail fast, not leave the ask waiting for an answer.
      .catch(() => {
        if (!response.headersSent) response.writeHead(500, { 'Content-Type': 'text/plain' })
        response.end('bad model request')
      })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  return {
    url: `http://127.0.0.1:${port}/v1`,
    prompts,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      }),
  }
}

/** An iCalendar timestamp: UTC, seconds precision, no punctuation. */
const icsTimestamp = (at: number): string =>
  new Date(at)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z')

/** One upcoming event, so the calendar reader has something real to parse. */
const calendarFile = (summary: string, startsAt: number): string =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Nexuus E2E//Statement 6//EN',
    'BEGIN:VEVENT',
    `UID:statement-six-${startsAt}`,
    `DTSTAMP:${icsTimestamp(Date.now())}`,
    `DTSTART:${icsTimestamp(startsAt)}`,
    `DTEND:${icsTimestamp(startsAt + 60 * 60 * 1000)}`,
    `SUMMARY:${summary}`,
    'LOCATION:Room 6',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n')

/**
 * Writes the model endpoint, the chosen calendar file and one unread mail item
 * into the profile's real database while the app is closed.
 */
const seedProfile = (userDataDir: string, modelBase: string, calendarPath: string): void => {
  const db = new Database(join(userDataDir, 'data', 'nexuus.db'))
  try {
    db.prepare('INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)').run(
      'llm_base',
      modelBase,
      Date.now(),
    )
    db.prepare('INSERT OR REPLACE INTO calendar_meta (key, value) VALUES (?, ?)').run(
      'calendar_path',
      calendarPath,
    )
    db.prepare(
      'INSERT OR REPLACE INTO inbox_items (id, title, body, source, received_at, read) VALUES (?, ?, ?, ?, ?, 0)',
    ).run('e2e-statement-six-mail', MAIL_TITLE, MAIL_BODY, 'E2E', Date.now())
    // The starter inbox items are not part of this statement; marking them read
    // keeps the ask's source list exactly the three sources under test.
    db.prepare("UPDATE inbox_items SET read = 1 WHERE id IN ('welcome', 'inbox-first-run')").run()
  } finally {
    db.close()
  }
}

const enterDesk = async (window: Page): Promise<void> => {
  const heading = window.getByRole('heading', { level: 1 })
  await expect(heading).toHaveText(/^(Arrival|Desk)$/)
  if ((await heading.textContent()) === 'Arrival') {
    await window.getByLabel('AI key').fill('sk-e2e-statement-6')
    await window.getByRole('button', { name: 'Enter the desk' }).click()
  }
  await expect(heading).toHaveText('Desk')
}

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('statement 6: workbook, calendar and mail inform one view, answer together, and degrade visibly', async ({}, testInfo) => {
  const steps: Step[] = []
  const assertStep = (step: string, expected: unknown, actual: unknown): void => {
    steps.push({ step, expected, actual, ok: JSON.stringify(expected) === JSON.stringify(actual) })
  }
  const userDataDir = makeUserDataDir()
  const calendarPath = join(userDataDir, 'statement-six.ics')
  const startsAt = Date.now() + 2 * 60 * 60 * 1000
  const stub = await startModelStub()
  let app: ElectronApplication | undefined
  let askSourceNames: string[] = []
  let viewSourceNames: string[] = []
  try {
    mkdirSync(join(userDataDir, 'data'), { recursive: true })
    writeFileSync(join(userDataDir, 'data', 'workbook.csv'), WORKBOOK_V1)

    // Launch 1: arrive, enter the desk, and record the workbook baseline.
    const first = await launch(userDataDir)
    try {
      const window = await first.firstWindow()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Arrival')
      await enterDesk(window)
      await expect(window.getByRole('region', { name: 'Opening brief' })).toBeVisible()
    } finally {
      await first.close()
    }

    // Now the other two sources exist, and the workbook has changed since the baseline.
    writeFileSync(calendarPath, calendarFile(EVENT_SUMMARY, startsAt))
    writeFileSync(join(userDataDir, 'data', 'workbook.csv'), WORKBOOK_V2)
    seedProfile(userDataDir, stub.url, calendarPath)

    app = await launch(userDataDir)
    const window = await app.firstWindow()
    await enterDesk(window)
    const brief = window.getByRole('region', { name: 'Opening brief' })
    const combined = window.getByRole('region', { name: 'Combined view' })
    const sourceLine = (id: string) =>
      combined.getByRole('list', { name: 'Sources' }).locator(`li[data-source="${id}"]`)
    const workbookEntry = brief.getByRole('listitem').filter({ hasText: WORKBOOK_ROW_TEXT })
    const mailEntry = brief.getByRole('listitem').filter({ hasText: MAIL_TITLE })
    const calendarEntry = combined
      .getByRole('list', { name: 'Pooled items' })
      .locator('li[data-source="calendar"]')
      .filter({ hasText: EVENT_SUMMARY })

    // --- Acceptance 1: the Desk, one view, shows workbook, calendar and mail entries.
    // The opening brief owns the workbook and mail entries; the combined region owns
    // the calendar entry and every source's state (the Desk deliberately omits the
    // other two from its pooled list so no entry is shown twice).
    await expect(workbookEntry).toHaveCount(1)
    await expect(mailEntry).toHaveCount(1)
    await expect(calendarEntry).toHaveCount(1)
    for (const id of ['workbook', 'calendar', 'mail']) {
      await expect(sourceLine(id)).toHaveAttribute('data-source-status', 'ready')
    }
    viewSourceNames = await combined
      .getByRole('list', { name: 'Sources' })
      .getByRole('listitem')
      .allTextContents()
    assertStep('the Desk shows a workbook entry', true, (await workbookEntry.count()) === 1)
    assertStep('the Desk shows a mail entry', true, (await mailEntry.count()) === 1)
    assertStep('the Desk shows a calendar entry', true, (await calendarEntry.count()) === 1)
    assertStep(
      'every source is ready in the combined view',
      ['ready', 'ready', 'ready'],
      await Promise.all(
        ['workbook', 'calendar', 'mail'].map((id) =>
          sourceLine(id).getAttribute('data-source-status'),
        ),
      ),
    )

    const connectedShot = testInfo.outputPath('statement-6-connected.png')
    await window.screenshot({ path: connectedShot })
    await testInfo.attach('statement-6-connected.png', {
      path: connectedShot,
      contentType: 'image/png',
    })

    // --- Acceptance 2: a question about the shared subject is answered from the sources.
    await window.getByLabel('Ask a question').fill(`What do I have on the ${SHARED_SUBJECT}?`)
    await window.getByRole('button', { name: 'Ask' }).click()
    const answer = window.locator('[data-answer-state]').first()
    await expect(answer).toHaveAttribute('data-answer-state', 'complete')
    const answerText = (await answer.locator('p').first().textContent()) ?? ''
    // The last call is this ask; no earlier launch asked anything.
    const prompt = stub.prompts.at(-1) ?? ''
    const namedInText = [WORKBOOK_ROW_TEXT, EVENT_SUMMARY, MAIL_TITLE].filter((entry) =>
      answerText.includes(entry),
    )
    askSourceNames = await answer.locator('section ul li').allTextContents()
    const expectedNames = ['workbook.csv', basename(calendarPath), MAIL_TITLE]
    assertStep(
      'the model prompt carried the workbook entry',
      true,
      prompt.includes(WORKBOOK_ROW_TEXT),
    )
    assertStep('the model prompt carried the calendar entry', true, prompt.includes(EVENT_SUMMARY))
    assertStep('the model prompt carried the mail entry', true, prompt.includes(MAIL_TITLE))
    assertStep(
      'the answer names all three entries about the shared subject',
      [WORKBOOK_ROW_TEXT, EVENT_SUMMARY, MAIL_TITLE],
      namedInText,
    )
    assertStep(
      'the answer ties them to the shared subject',
      true,
      answerText.includes(SHARED_SUBJECT),
    )
    assertStep(
      'the answer sources are exactly the three sources, no extras',
      expectedNames.toSorted(),
      askSourceNames.toSorted(),
    )

    // --- Acceptance 3: one source unavailable is labelled, the others still show.
    rmSync(calendarPath)
    await window.reload()
    await enterDesk(window)
    await expect(combined).toHaveAttribute('data-work-state', 'success')
    await expect(sourceLine('calendar')).toHaveAttribute('data-source-status', 'unavailable')
    await expect(sourceLine('calendar')).toContainText('The calendar file was not found.')
    await expect(sourceLine('workbook')).toHaveAttribute('data-source-status', 'ready')
    await expect(sourceLine('mail')).toHaveAttribute('data-source-status', 'ready')
    await expect(workbookEntry).toHaveCount(1)
    await expect(mailEntry).toHaveCount(1)
    await expect(calendarEntry).toHaveCount(0)
    await expect(combined).toContainText('The calendar is not available, so this is partial.')
    await expect(combined.getByRole('button', { name: 'Try again' })).toBeVisible()
    assertStep(
      'the unavailable source is labelled unavailable',
      'unavailable',
      await sourceLine('calendar').getAttribute('data-source-status'),
    )
    assertStep(
      'the workbook still shows while the calendar is unavailable',
      'ready',
      await sourceLine('workbook').getAttribute('data-source-status'),
    )
    assertStep(
      'mail still shows while the calendar is unavailable',
      'ready',
      await sourceLine('mail').getAttribute('data-source-status'),
    )
    assertStep(
      'the stale calendar entry is gone, not silently kept',
      0,
      await calendarEntry.count(),
    )
    assertStep(
      'the workbook entry still shows while the calendar is unavailable',
      1,
      await workbookEntry.count(),
    )
    assertStep(
      'the mail entry still shows while the calendar is unavailable',
      1,
      await mailEntry.count(),
    )
    assertStep(
      'the combined view says it is partial',
      true,
      ((await combined.textContent()) ?? '').includes(
        'The calendar is not available, so this is partial.',
      ),
    )

    const degradedShot = testInfo.outputPath('statement-6-degraded.png')
    await window.screenshot({ path: degradedShot })
    await testInfo.attach('statement-6-degraded.png', {
      path: degradedShot,
      contentType: 'image/png',
    })

    expect(steps.filter((step) => !step.ok)).toEqual([])
  } finally {
    try {
      await app?.close()
    } catch {
      // The app is already closed.
    }
    const log: Statement6Log = {
      statement: 6,
      platform: process.platform,
      arch: process.arch,
      recordedAt: new Date().toISOString(),
      real: [
        'packaged Electron app on a disposable profile',
        'workbook CSV delta over the SQLite snapshot baseline',
        'calendar .ics file read through the calendar store path',
        'inbox_items read as mail',
        'the combined view over work-view:get',
        'the ask path over ask:start, with its context and sources',
        'the renderer: opening brief, combined view and answer sources',
      ],
      stubbed: [
        'the model endpoint: a local OpenAI-compatible SSE stub answers from the prompt it received',
      ],
      steps,
      modelCalls: stub.prompts.length,
      sourceNames: { view: viewSourceNames, ask: askSourceNames },
    }
    const logPath = testInfo.outputPath('statement-6.json')
    writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`)
    await stub.close()
    removeUserDataDir(userDataDir)
  }
})
