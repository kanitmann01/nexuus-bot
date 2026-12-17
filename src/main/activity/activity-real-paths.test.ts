// @vitest-environment node
// Real-path negative controls: sentinels driven through the actual mail watch,
// workbook/calendar/settings handlers, memory gate, store reader and ask
// service must never reach activity_events rows, trail list/search, or CSV.
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '../../shared/ipc-channels'
import { createAskService } from '../ask/ask-service'
import { createStoreReader, STORE_REFUSED_PREFIX } from '../ask/store-reads'
import { setCalendarPath } from '../calendar/calendar-store'
import { composeCalendarView } from '../calendar/calendar-view'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { inboxItems } from '../database/schema'
import {
  handleActivityList,
  handleCalendarViewRequest,
  handleSettingsSet,
  handleWorkbookDelta,
} from '../ipc'
import { MailWatch, mailThreadItemId } from '../mail/mail-watch'
import { createMemoryGate } from '../memory/memory-gate'
import { createModelCallLedger } from '../model/model-call-ledger'
import { createModelClient } from '../model/model-client'
import { workbookPath } from '../workbook/workbook-files'
import {
  buildActivityCsv,
  createActivityRecorder,
  hashedThreadId,
  listActivity,
  listActivityForExport,
} from './activity-store'

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
const navigationTargets = { appFileUrl: APP_URL, devServerUrl: undefined }

const directories: string[] = []
const handles: DatabaseHandle[] = []

const freshDirectory = (prefix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  directories.push(directory)
  return directory
}
const freshDb = (): DatabaseHandle => {
  const handle = openDatabase(freshDirectory('nexuus-activity-real-'))
  handles.push(handle)
  return handle
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** The three surfaces a sentinel must never reach: raw table, list/search, CSV. */
const absentEverywhere = (db: DatabaseHandle, sentinel: string): void => {
  const raw = JSON.stringify(db.sqlite.prepare('SELECT * FROM activity_events').all())
  expect(raw).not.toContain(sentinel)
  expect(JSON.stringify(listActivity(db.sqlite, { showRoutine: true }))).not.toContain(sentinel)
  const searched = handleActivityList({
    senderUrl: APP_URL,
    payload: { search: sentinel, showRoutine: true },
    navigationTargets,
    database: db,
  })
  expect(searched.ok && searched.data.rows).toEqual([])
  expect(buildActivityCsv(listActivityForExport(db.sqlite, { showRoutine: true }))).not.toContain(
    sentinel,
  )
}

const activityRows = (db: DatabaseHandle): Record<string, unknown>[] =>
  db.sqlite.prepare('SELECT * FROM activity_events ORDER BY rowid').all() as Record<
    string,
    unknown
  >[]

describe('mail watch real path', () => {
  // pins: poll and handled rows carry counts and a thread digest only
  it('keeps subject, sender and body sentinels out of poll and handled rows', async () => {
    const db = freshDb()
    const data = freshDirectory('nexuus-activity-mail-')
    const mail = join(data, 'mail')
    mkdirSync(mail, { recursive: true })
    const SUBJECT = 'SENTINEL-MAIL-SUBJECT-4711'
    const SENDER = 'sentinel-sender@example.invalid'
    const BODY = 'SENTINEL-MAIL-BODY-4711'
    writeFileSync(
      join(mail, 'a.eml'),
      `From: ${SENDER}\nSubject: ${SUBJECT}\nMessage-ID: <1@x>\nDate: Wed, 11 Nov 2026 12:00:00 GMT\n\n${BODY}\n`,
    )
    const watcher = new MailWatch({
      database: db,
      dataDirectory: data,
      clock: () => 1_000,
      folderFallback: null,
      env: {},
      activity: createActivityRecorder({ database: db }),
    })
    const status = await watcher.setFolder(mail)
    expect(status).toMatchObject({ state: 'watching', messages: 1, filed: 1 })
    expect(watcher.markHandled(mailThreadItemId(SUBJECT))).toBe(true)

    const rows = activityRows(db)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      kind: 'Mail',
      action: 'poll',
      status: 'watching',
      detail_code: 'messages=1,filed=1,unparsed=0',
      routine: 1,
    })
    expect(rows[1]).toMatchObject({
      kind: 'Mail',
      action: 'handled',
      target: hashedThreadId(SUBJECT),
      routine: 0,
    })
    absentEverywhere(db, SUBJECT)
    absentEverywhere(db, SENDER)
    absentEverywhere(db, BODY)
  })
})

describe('workbook and calendar handler real paths', () => {
  // pins: a sentinel cell value never reaches the trail; counts and basename do
  it('records the workbook basename and counts only', async () => {
    const db = freshDb()
    const CELL = 'SENTINEL-CELL-VALUE-8150'
    const result = await handleWorkbookDelta({
      senderUrl: APP_URL,
      payload: {},
      navigationTargets,
      workbookName: 'plan.csv',
      activity: createActivityRecorder({ database: db }),
      readWorkbookDelta: async () => ({
        status: 'ok',
        baselineCapturedAt: 1,
        windowCovered: true,
        delta: {
          added: [
            { id: 'r1', text: CELL, amountCents: '100', updatedAt: '2026-01-01T00:00:00.000Z' },
          ],
          removed: [],
          changed: [],
        },
      }),
    })
    expect(result.ok).toBe(true)
    const rows = activityRows(db)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      kind: 'File',
      action: 'read',
      target: 'plan.csv',
      detail_code: 'added=1,removed=0,changed=0',
      routine: 1,
    })
    absentEverywhere(db, CELL)
  })

  // pins: sentinel event text never reaches the trail; calendar basename and count do
  it('records the calendar basename and event count only', async () => {
    const db = freshDb()
    const TITLE = 'SENTINEL-EVENT-TITLE-3390'
    const path = join(freshDirectory('SENTINEL-PATH-3390-'), 'trips.ics')
    writeFileSync(
      path,
      [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'UID:u1',
        `SUMMARY:${TITLE}`,
        'DTSTART:20260401T091500Z',
        'LOCATION:SENTINEL-LOCATION-3390',
        'ATTENDEE;CN=SENTINEL-ATTENDEE-3390:mailto:test@example.invalid',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n'),
    )
    setCalendarPath(db, path)
    const result = await handleCalendarViewRequest({
      senderUrl: APP_URL,
      payload: {},
      navigationTargets,
      calendarName: () => 'trips.ics',
      activity: createActivityRecorder({ database: db }),
      readCalendarView: () => composeCalendarView({ database: db, now: Date.UTC(2026, 3, 1, 8) }),
    })
    expect(result).toMatchObject({
      ok: true,
      data: {
        path: 'trips.ics',
        events: [
          {
            summary: TITLE,
            location: 'SENTINEL-LOCATION-3390',
            attendeeNames: ['SENTINEL-ATTENDEE-3390'],
          },
        ],
      },
    })
    const rows = activityRows(db)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      kind: 'File',
      action: 'read',
      target: 'trips.ics',
      detail_code: 'events=1',
      routine: 1,
    })
    absentEverywhere(db, TITLE)
    absentEverywhere(db, 'SENTINEL-LOCATION-3390')
    absentEverywhere(db, 'SENTINEL-ATTENDEE-3390')
    absentEverywhere(db, 'SENTINEL-PATH-3390')
  })
})

describe('settings real path', () => {
  // pins: llm_base and llm_model values are never recorded, key names only
  it('keeps both text setting values out of every surface', () => {
    const db = freshDb()
    const activity = createActivityRecorder({ database: db })
    const base = handleSettingsSet({
      senderUrl: APP_URL,
      payload: { key: 'llm_base', value: 'https://SENTINEL-BASE-6161.example/v1' },
      navigationTargets,
      database: db,
      activity,
    })
    const model = handleSettingsSet({
      senderUrl: APP_URL,
      payload: { key: 'llm_model', value: 'SENTINEL-MODEL-6161' },
      navigationTargets,
      database: db,
      activity,
    })
    expect(base.ok).toBe(true)
    expect(model.ok).toBe(true)
    expect(activityRows(db).map((row) => row.target)).toEqual(['llm_base', 'llm_model'])
    absentEverywhere(db, 'SENTINEL-BASE-6161')
    absentEverywhere(db, 'SENTINEL-MODEL-6161')
  })
})

describe('memory gate real path', () => {
  // pins: remember/correct/forget each record one id+kind row; contents never recorded
  it('records correct and forget by id and kind with contents absent', () => {
    const db = freshDb()
    const gate = createMemoryGate({
      database: db,
      activity: createActivityRecorder({ database: db }),
    })
    const first = gate.request({
      op: 'remember',
      actor: 'agent',
      reason: 'SENTINEL-REASON-2231',
      kind: 'fact',
      content: 'SENTINEL-MEMORY-OLD-2231',
    })
    expect(first.ok).toBe(true)
    if (!first.ok || !('id' in first.data)) throw new Error('expected one memory')
    const corrected = gate.request({
      op: 'correct',
      actor: 'user',
      reason: 'SENTINEL-REASON-2231',
      id: first.data.id,
      content: 'SENTINEL-MEMORY-NEW-2231',
    })
    expect(corrected.ok).toBe(true)
    if (!corrected.ok || !('id' in corrected.data)) throw new Error('expected one memory')
    const forgotten = gate.request({
      op: 'forget',
      actor: 'user',
      reason: 'SENTINEL-FORGET-REASON-2231',
      id: corrected.data.id,
    })
    expect(forgotten.ok).toBe(true)

    const rows = activityRows(db)
    expect(rows.map((row) => row.action)).toEqual(['remember', 'correct', 'forget'])
    expect(rows.map((row) => row.detail_code)).toEqual(['fact', 'fact', 'fact'])
    absentEverywhere(db, 'SENTINEL-MEMORY-OLD-2231')
    absentEverywhere(db, 'SENTINEL-MEMORY-NEW-2231')
    absentEverywhere(db, 'SENTINEL-REASON-2231')
    absentEverywhere(db, 'SENTINEL-FORGET-REASON-2231')
  })
})

describe('store reader real paths', () => {
  // pins: inbox reads record counts only; workbook failure records the file basename
  it('records inbox counts and the workbook file basename on failure', async () => {
    const db = freshDb()
    db.orm
      .insert(inboxItems)
      .values([
        {
          id: 'i1',
          title: 'SENTINEL-INBOX-TITLE-9090',
          body: 'SENTINEL-INBOX-BODY-9090',
          source: 'Nexuus',
          receivedAt: new Date(1_800_000_000_000),
          read: false,
        },
        {
          id: 'i2',
          title: 'plain',
          body: 'plain body',
          source: 'Nexuus',
          receivedAt: new Date(1_800_000_000_000),
          read: true,
        },
      ])
      .run()
    const emptyDir = freshDirectory('nexuus-activity-empty-')
    const reader = createStoreReader({
      database: db,
      dataSourcePath: () => emptyDir,
      env: {},
      activity: createActivityRecorder({ database: db }),
    })
    const inboxResult = await reader({ store: 'inbox' } as never)
    expect(inboxResult.text).toContain('inbox:')
    const failed = await reader({ store: 'workbook' } as never)
    expect(failed.text.startsWith(STORE_REFUSED_PREFIX)).toBe(true)

    const rows = activityRows(db)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      kind: 'File',
      action: 'read',
      target: 'inbox',
      status: 'ok',
      detail_code: 'items=2,unread=1',
    })
    expect(rows[1]).toMatchObject({
      kind: 'File',
      action: 'read',
      target: workbookPath(emptyDir).split(/[\\/]/).at(-1),
      status: 'failed',
    })
    absentEverywhere(db, 'SENTINEL-INBOX-TITLE-9090')
    absentEverywhere(db, 'SENTINEL-INBOX-BODY-9090')
    absentEverywhere(db, emptyDir)
  })
})

type Proposal = { proposalId: string; payloadHash: string; action: string }

class Sender extends EventEmitter {
  sent: { channel: string; payload: Proposal }[] = []
  send = vi.fn((channel: string, payload: never) => this.sent.push({ channel, payload }))
  isDestroyed = () => false
}

const fence = (action: unknown): string =>
  `Here.\n\`\`\`nexuus-action\n${JSON.stringify(action)}\n\`\`\`\n`

const makeService = (
  db: DatabaseHandle,
  sender: Sender,
  reply: (question: string) => string,
  extra: { readStore?: never; provider?: unknown } = {},
) => {
  let asks = 0
  const activity = createActivityRecorder({ database: db })
  const provider =
    extra.provider ??
    ({
      chat: vi.fn(),
      stream: async function* (question: string) {
        yield { type: 'text', text: reply(question) }
        yield { type: 'complete' }
      },
    } as never)
  const service = createAskService({
    provider: provider as never,
    navigationTargets,
    database: db,
    confirm: async () => true,
    memory: createMemoryGate({ database: db, activity }),
    activityRecorder: activity,
    ...(extra.readStore ? { readStore: extra.readStore } : {}),
  })
  const ask = async (question = 'q'): Promise<void> => {
    asks += 1
    await service.start({
      sender: sender as never,
      senderUrl: APP_URL,
      payload: {
        requestId: `00000000-0000-4000-8000-${String(asks).padStart(12, '0')}`,
        question,
      },
    })
  }
  const proposals = (): Proposal[] =>
    sender.sent
      .filter((entry) => entry.channel === IPC_CHANNELS.actionProposed)
      .map((e) => e.payload)
  const decide = async (kind: 'approve' | 'dismiss'): Promise<{ ok: boolean }> => {
    const proposal = proposals().at(-1) as Proposal
    const payload = { proposalId: proposal.proposalId, payloadHash: proposal.payloadHash }
    return (
      kind === 'approve'
        ? service.approve({ sender: sender as never, senderUrl: APP_URL, payload })
        : service.dismiss({ sender: sender as never, senderUrl: APP_URL, payload })
    ) as Promise<{
      ok: boolean
    }>
  }
  return { ask, decide, proposals, activity }
}

describe('decision targets through the ask service (P1 writer)', () => {
  // pins: an approved commitment stores its proposal id, never its text, in feedback
  it('stores the proposal id for commitment.add and keeps the repropose exemption', async () => {
    const db = freshDb()
    const sender = new Sender()
    const TEXT = 'SENTINEL-COMMITMENT-TEXT-7749'
    const reply = (): string => fence({ action: 'commitment.add', params: { text: TEXT } })
    const { ask, decide, proposals } = makeService(db, sender, reply)
    await ask()
    const proposal = proposals().at(-1) as Proposal
    expect((await decide('approve')).ok).toBe(true)
    const stored = db.sqlite
      .prepare('SELECT item_id FROM feedback_events WHERE action = ?')
      .get('commitment.add') as { item_id: string }
    expect(stored.item_id).toBe(proposal.proposalId)
    absentEverywhere(db, TEXT)
    const trail = listActivity(db.sqlite, { kind: 'Decision' })
    expect(trail.rows).toEqual([expect.objectContaining({ target: proposal.proposalId })])
    // The commitment.add exemption is unchanged: the same words may be proposed again.
    await ask()
    expect(proposals()).toHaveLength(2)
  })

  // pins: a dismissed mail-thread file stores a digest; re-proposal stays blocked
  // (inbox.mark_read item ids are a 32-char alphabet, so a mail-thread id can
  // only reach feedback through mail.file / mail.reply: the leak paths here)
  it('stores a digest for a mail-thread file and still blocks the re-proposal', async () => {
    const db = freshDb()
    const SUBJECT = 'SENTINEL-DECISION-SUBJECT-6612'
    const itemId = mailThreadItemId(SUBJECT)
    db.orm
      .insert(inboxItems)
      .values({
        id: itemId,
        title: SUBJECT,
        body: 'SENTINEL-DECISION-BODY-6612',
        source: SUBJECT,
        receivedAt: new Date(1_800_000_000_000),
        read: false,
      })
      .run()
    const sender = new Sender()
    const reply = (): string => fence({ action: 'mail.file', params: { itemId } })
    const { ask, decide, proposals } = makeService(db, sender, reply)
    await ask()
    expect((await decide('dismiss')).ok).toBe(true)
    const stored = db.sqlite
      .prepare('SELECT item_id FROM feedback_events WHERE action = ?')
      .get('mail.file') as { item_id: string }
    expect(stored.item_id.startsWith('v1:')).toBe(true)
    expect(stored.item_id).not.toContain(SUBJECT)
    absentEverywhere(db, SUBJECT)
    absentEverywhere(db, 'SENTINEL-DECISION-BODY-6612')
    await ask()
    expect(proposals()).toHaveLength(1)
  })

  // pins: a dismissed identical mail.send stays blocked under the digest identity
  it('keeps the already-decided block for an identical mail.send', async () => {
    const db = freshDb()
    const sender = new Sender()
    const SUBJECT = 'SENTINEL-SEND-SUBJECT-5520'
    const BODY = 'SENTINEL-SEND-BODY-5520'
    const reply = (): string =>
      fence({
        action: 'mail.send',
        params: { to: 'priya@example.com', subject: SUBJECT, body: BODY },
      })
    const { ask, decide, proposals } = makeService(db, sender, reply)
    await ask()
    expect((await decide('dismiss')).ok).toBe(true)
    const stored = db.sqlite
      .prepare('SELECT item_id FROM feedback_events WHERE action = ?')
      .get('mail.send') as { item_id: string }
    expect(stored.item_id.startsWith('v1:')).toBe(true)
    absentEverywhere(db, SUBJECT)
    absentEverywhere(db, BODY)
    await ask()
    expect(proposals()).toHaveLength(1)
  })
})

describe('ask service sentinel prompt and answer', () => {
  // pins: ledger text stays in model_calls only; the trail records outcomes, not text
  it('keeps prompt, answer and store-refusal sentinels out of the trail', async () => {
    const db = freshDb()
    const sender = new Sender()
    const PROMPT = 'SENTINEL-Ask-PROMPT-8814'
    const ANSWER = 'SENTINEL-Ask-ANSWER-8814'
    const STORE = 'SENTINEL-STORE-REFUSAL-8814'
    const frames = (text: string): string =>
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n` +
      'data: [DONE]\n\n'
    const provider = createModelClient({
      readConfig: () => ({ baseUrl: 'https://model.example/v1', model: 'm', apiKey: 'k' }),
      timeoutMs: 1000,
      ledger: createModelCallLedger(db),
      fetch: async (_url, init) => {
        const body = String(init?.body)
        const text = body.includes('Tool read-store result')
          ? ANSWER
          : '```nexuus-tool\n{"tool":"read-store","read":{"store":"workbook"}}\n```'
        return new Response(frames(text), { headers: { 'Content-Type': 'text/event-stream' } })
      },
    })
    const { ask } = makeService(db, sender, () => '', {
      provider,
      readStore: (async () => ({
        text: `${STORE_REFUSED_PREFIX} ${STORE}`,
        sources: [],
      })) as never,
    })
    await ask(PROMPT)
    // Sanity: the ledger itself holds the text by design; the trail must not.
    const ledgerText = JSON.stringify(
      db.sqlite.prepare('SELECT request_text, response_text FROM model_calls').all(),
    )
    expect(ledgerText).toContain(PROMPT)
    expect(ledgerText).toContain(ANSWER)
    const refused = listActivity(db.sqlite, { kind: 'Agent', showRoutine: true }).rows
    expect(refused).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'tool-refused',
          target: 'read-store',
          status: 'refused',
        }),
        expect.objectContaining({ action: 'pass' }),
      ]),
    )
    expect(refused).toHaveLength(2)
    absentEverywhere(db, PROMPT)
    absentEverywhere(db, ANSWER)
    absentEverywhere(db, STORE)
  })
})
