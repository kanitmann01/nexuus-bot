// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createActivityRecorder, listActivity } from './activity/activity-store'
import { readCalendarDocument } from './calendar/calendar-file'
import { getCalendarPath, setCalendarPath } from './calendar/calendar-store'
import { type DatabaseHandle, openDatabase } from './database/database'
import { listInboxItems } from './database/inbox-repository'
import { inboxItems } from './database/schema'
import {
  DATA_SOURCE_SETTING_KEY,
  getSetting,
  isSampleDataActive,
  MAIL_FOLDER_SETTING_KEY,
  setSetting,
} from './database/settings-repository'
import { listSnapshots, saveSnapshotIfChanged } from './database/workbook-snapshot-repository'
import { createInboxCardsApi } from './inbox/inbox-card-service'
import { readMailFolderReported } from './mail/mail-core'
import { MailWatch } from './mail/mail-watch'
import { createSampleDeskApi } from './sample-desk'
import { readWorkbookDelta } from './workbook/workbook-delta-service'
import { getWorkbookMapping, setWorkbookMapping } from './workbook/workbook-mapping'

let directory: string
let database: DatabaseHandle
const now = new Date('2026-12-10T12:00:00.000Z')

const dataSource = {
  get: () => {
    const stored = getSetting(database, DATA_SOURCE_SETTING_KEY)
    return { path: stored ?? directory, isDefault: stored === null }
  },
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'nexuus-sample-desk-'))
  database = openDatabase(join(directory, 'data'))
})

afterEach(() => {
  database.close()
  rmSync(directory, { recursive: true, force: true })
})

const create = (at: () => Date = () => now, env: NodeJS.ProcessEnv = {}, withCards = false) =>
  createSampleDeskApi(
    database,
    directory,
    dataSource,
    at,
    withCards ? createInboxCardsApi(database, { now: at }) : undefined,
    env,
  )

const sampleMailFolderOf = (folder: string): string => join(folder, 'sample-mail')

const SAMPLE_KEYS = [
  'sample_data',
  'sample_desk_seeded',
  'sample_cards_seeded',
  'sample_card_ids',
  'sample_source_path',
  'sample_previous_source_path',
] as const

describe('the sample desk', () => {
  it('writes a mapped sales workbook whose baseline makes the first brief show added, changed and removed', async () => {
    const sample = create()
    const result = sample.use()

    expect(result.active).toBe(true)
    expect(getSetting(database, DATA_SOURCE_SETTING_KEY)).toBe(result.path)
    expect(isSampleDataActive(database)).toBe(true)
    expect(sample.isActive()).toBe(true)
    const csv = readFileSync(join(result.path, 'sample-workbook.csv'), 'utf8')
    expect(csv).toMatch(/^Deal,Region,Stage,Amount,Close date,Owner\n/)
    expect(csv).toContain('Northwind renewal,North,Proposal,12500,')

    const mapping = getWorkbookMapping(database, result.path)
    expect(mapping?.sheet).toBeNull()
    expect(mapping?.columns).toEqual({
      deal: 'Deal',
      region: 'Region',
      stage: 'Stage',
      amount: 'Amount',
      close: 'Close date',
    })
    expect(mapping?.filePath).toBe(join(result.path, 'sample-workbook.csv'))

    const inbox = listInboxItems(database)
    expect(inbox).toHaveLength(3)
    expect(inbox.every((item) => item.source === 'Sample')).toBe(true)

    const brief = await readWorkbookDelta({
      db: database,
      dataSourcePath: result.path,
      now: now.getTime(),
      readOnly: true,
    })
    expect(brief.status).toBe('ok')
    if (brief.status !== 'ok' || !('mode' in brief))
      throw new Error('expected a mapped sample delta')
    expect(brief.delta.added).toHaveLength(1)
    expect(brief.delta.added[0]?.deal.display).toBe('Globex pilot')
    expect(brief.delta.removed).toHaveLength(1)
    expect(brief.delta.removed[0]?.deal.display).toBe('Contoso pilot')
    expect(brief.delta.changed).toHaveLength(1)
    expect(brief.delta.changed[0]?.before.deal.display).toBe('Northwind renewal')
    expect(brief.delta.changed[0]?.before.amount.display).toBe('11800')
    expect(brief.delta.changed[0]?.after.amount.display).toBe('12500')
    // Same deal and close date on both sides: the pairing reads as one change.
    expect(brief.delta.changed[0]?.before.close.display).toBe(
      brief.delta.changed[0]?.after.close.display,
    )
  })

  it('seeds a calendar flow file generated at seed time with three events and an overlapping pair', async () => {
    const sample = create()
    const { path } = sample.use()
    const calendarPath = getCalendarPath(database)
    expect(calendarPath).toBe(join(path, 'sample-calendar.json'))

    const document = await readCalendarDocument({ path: calendarPath ?? '', now: now.getTime() })
    expect(document.generatedAt).toBe(now.getTime())
    expect(document.events).toHaveLength(3)
    const [first, second] = document.events
    expect(first?.attendees).toBe(2)
    expect(first?.attendeeNames).toEqual(['Sample Person A', 'Sample Person B'])
    expect(second?.attendees).toBe(4)
    expect(second?.attendeeNames).toEqual([])
    // The second event starts before the first one ends.
    expect(second?.startsAt).toBeLessThan(first?.endsAt ?? 0)
    expect(second?.startsAt).toBeGreaterThanOrEqual(first?.startsAt ?? 0)
  })

  it('seeds mail fixtures the real parser reads, with the sentinel only in the body', async () => {
    const sample = create()
    const { path } = sample.use()
    const mailFolder = sampleMailFolderOf(path)
    expect(getSetting(database, MAIL_FOLDER_SETTING_KEY)).toBe(mailFolder)

    const read = readMailFolderReported(mailFolder)
    expect(read.unparsed).toBe(0)
    expect(read.messages).toHaveLength(3)
    for (const message of read.messages) {
      expect(message.subject).toContain('Sample mail:')
      expect(message.dateTs).toBeGreaterThan((now.getTime() - 24 * 3_600_000) / 1000)
      expect(message.dateTs).toBeLessThanOrEqual(now.getTime() / 1000)
    }
    expect(JSON.stringify(read.messages)).not.toContain('SAMPLE-MAIL-BODY-SENTINEL-283')
    const raw = readFileSync(join(mailFolder, 'sample-mail-1.eml'), 'utf8')
    expect(raw).toContain('\n\n')
    expect(raw).toContain('SAMPLE-MAIL-BODY-SENTINEL-283')
    expect(raw.slice(0, raw.indexOf('\n\n'))).not.toContain('SAMPLE-MAIL-BODY-SENTINEL-283')
  })

  it('never wires the sample calendar or mail over a real stored path', () => {
    const realCalendar = join(directory, 'real-calendar.json')
    const realMail = join(directory, 'real-mail')
    setCalendarPath(database, realCalendar)
    setSetting(database, MAIL_FOLDER_SETTING_KEY, realMail)

    create().use()

    expect(getCalendarPath(database)).toBe(realCalendar)
    expect(getSetting(database, MAIL_FOLDER_SETTING_KEY)).toBe(realMail)
  })

  it('never wires the sample mail over an env override or a populated default OneDrive folder', () => {
    const envFolder = join(directory, 'env-mail')
    create(() => now, { NEXUUS_MAIL_FOLDER: envFolder }).use()
    expect(getSetting(database, MAIL_FOLDER_SETTING_KEY)).toBeNull()
  })

  it('leaves the sample mail unwired while the default OneDrive folder already holds messages', () => {
    const oneDrive = join(directory, 'onedrive')
    const fallback = join(oneDrive, 'Nexuus Mail')
    mkdirSync(fallback, { recursive: true })
    writeFileSync(
      join(fallback, 'real.eml'),
      'From: Real Sender <real@example.invalid>\nSubject: Real mail\n\nBody.\n',
      'utf8',
    )

    create(() => now, { OneDrive: oneDrive }).use()

    expect(getSetting(database, MAIL_FOLDER_SETTING_KEY)).toBeNull()
  })

  it('leaves the sample mail unwired while the default OneDrive folder holds only malformed messages', () => {
    const oneDrive = join(directory, 'onedrive')
    const fallback = join(oneDrive, 'Nexuus Mail')
    mkdirSync(fallback, { recursive: true })
    // No blank-line separator: the parser counts this file unparsed, with no
    // messages at all. An unparsed-only folder is still a folder holding
    // messages and must never be shadowed by the sample path.
    writeFileSync(
      join(fallback, 'broken.eml'),
      'From: Real Sender <real@example.invalid>\nSubject: Real mail\nBody without a separator.\n',
      'utf8',
    )
    expect(readMailFolderReported(fallback)).toEqual({ messages: [], unparsed: 1 })

    create(() => now, { OneDrive: oneDrive }).use()

    expect(getSetting(database, MAIL_FOLDER_SETTING_KEY)).toBeNull()
  })

  it('wires the sample mail when the default OneDrive folder is empty', () => {
    const oneDrive = join(directory, 'onedrive')
    mkdirSync(join(oneDrive, 'Nexuus Mail'), { recursive: true })

    const { path } = create(() => now, { OneDrive: oneDrive }).use()

    expect(getSetting(database, MAIL_FOLDER_SETTING_KEY)).toBe(sampleMailFolderOf(path))
  })

  it('keeps the body sentinel out of cards and the activity trail while sample mail is polled', async () => {
    const activity = createActivityRecorder({ database })
    const cards = createInboxCardsApi(database, { now: () => now, activity })
    const sample = createSampleDeskApi(database, directory, dataSource, () => now, cards, {})
    sample.use()

    const watch = new MailWatch({
      database,
      dataDirectory: directory,
      clock: () => now.getTime(),
      folderFallback: null,
      env: {},
      activity,
    })
    const status = await watch.poll()
    expect(status.state).toBe('watching')
    expect(status.messages).toBe(3)

    const cardText = JSON.stringify(cards.list())
    expect(cardText).not.toContain('SAMPLE-MAIL-BODY-SENTINEL-283')
    expect(cardText).not.toContain('Sample mail:')
    const trail = JSON.stringify(listActivity(database.sqlite, { showRoutine: true }))
    expect(trail).not.toContain('SAMPLE-MAIL-BODY-SENTINEL-283')
    expect(trail).not.toContain('Sample mail:')
  })

  it('refreshes the mail watch on clear, so the stale sample watching status never survives', async () => {
    const watch = new MailWatch({
      database,
      dataDirectory: directory,
      clock: () => now.getTime(),
      folderFallback: null,
      env: {},
    })
    const sample = createSampleDeskApi(
      database,
      directory,
      dataSource,
      () => now,
      undefined,
      {},
      () => {
        void watch.poll()
      },
    )
    sample.use()
    const polled = await watch.poll()
    expect(polled.state).toBe('watching')

    expect(sample.clear()).toEqual({ cleared: true })

    // No further poll from the test: the clear itself refreshed the watch.
    expect(watch.status().state).toBe('unconfigured')
  })

  it.skipIf(process.platform !== 'win32')(
    'still treats a case-folded sample folder path as inside it on win32',
    () => {
      const sample = create()
      const { path: folder } = sample.use()
      setCalendarPath(database, join(folder.toUpperCase(), 'sample-calendar.json'))

      expect(sample.clear()).toEqual({ cleared: true })

      expect(getCalendarPath(database)).toBeNull()
    },
  )

  it('defaults its clock to now', () => {
    const sample = createSampleDeskApi(database, directory, dataSource, undefined, undefined, {})

    expect(sample.use().active).toBe(true)
  })

  it('is not active when the folder no longer matches the sample', () => {
    const sample = create()
    sample.use()
    setSetting(database, DATA_SOURCE_SETTING_KEY, 'C:/somewhere/else')

    expect(isSampleDataActive(database)).toBe(true)
    expect(sample.isActive()).toBe(false)
  })

  it('rolls back activation when the store refuses the write', () => {
    const sample = create()
    const transaction = vi.spyOn(database.orm, 'transaction').mockImplementationOnce(() => {
      throw new Error('disk gone')
    })

    expect(() => sample.use()).toThrow('disk gone')
    transaction.mockRestore()

    expect(isSampleDataActive(database)).toBe(false)
    expect(getSetting(database, DATA_SOURCE_SETTING_KEY)).toBeNull()
  })

  it('seeds once while active, then clear removes exactly the sample and restores the prior folder', async () => {
    const cards = createInboxCardsApi(database, { now: () => now })
    const sample = createSampleDeskApi(database, directory, dataSource, () => now, cards, {})
    const realFolder = join(directory, 'real-folder')
    setSetting(database, DATA_SOURCE_SETTING_KEY, realFolder)
    const { path: folder } = sample.use()
    sample.use()
    expect(listInboxItems(database).filter((item) => item.source === 'Sample')).toHaveLength(3)

    // Real artifacts that must survive the clear untouched.
    database.orm
      .insert(inboxItems)
      .values({
        id: 'real-inbox-1',
        title: 'Real item',
        body: 'Real body',
        source: 'Real',
        receivedAt: now,
        read: false,
      })
      .run()
    const addedCard = cards.add({
      kind: 'suggestion',
      origin: 'real',
      title: 'Real card',
      body: 'Real card body',
      actionLabel: 'Accept',
    })
    if (addedCard.outcome !== 'added') throw new Error('expected the real card to be added')
    const otherFolder = join(directory, 'other-folder')
    saveSnapshotIfChanged(
      database,
      now.getTime() - 1000,
      [
        {
          id: 'real-1',
          text: 'Real row',
          amountCents: '100',
          updatedAt: '2026-12-09T00:00:00.000Z',
        },
      ],
      otherFolder,
    )
    setWorkbookMapping(database, otherFolder, {
      filePath: join(otherFolder, 'sales.csv'),
      sheet: null,
      columns: { deal: 'Deal', region: 'Region', stage: 'Stage', amount: 'Amount', close: 'Close' },
    })
    const sampleCardIds = JSON.parse(getSetting(database, 'sample_card_ids') ?? '[]') as string[]
    expect(sampleCardIds).toHaveLength(3)
    const listed = cards.list()
    expect([...listed.waiting, ...listed.dismissed].map((card) => card.id)).toContain(
      addedCard.card.id,
    )

    // A mail poll while sample is wired files the three sample threads.
    const watch = new MailWatch({
      database,
      dataDirectory: directory,
      clock: () => now.getTime(),
      folderFallback: null,
      env: {},
    })
    await watch.poll()
    expect(
      listInboxItems(database).filter((item) => item.id.startsWith('mail-thread:Sample mail:')),
    ).toHaveLength(3)

    expect(sample.clear()).toEqual({ cleared: true })

    expect(existsSync(folder)).toBe(false)
    expect(listSnapshots(database, folder)).toHaveLength(0)
    expect(listSnapshots(database, otherFolder)).toHaveLength(1)
    expect(getWorkbookMapping(database, folder)).toBeNull()
    expect(getWorkbookMapping(database, otherFolder)).not.toBeNull()
    expect(getSetting(database, DATA_SOURCE_SETTING_KEY)).toBe(realFolder)
    for (const key of SAMPLE_KEYS) expect(getSetting(database, key)).toBeNull()
    expect(getCalendarPath(database)).toBeNull()
    expect(getSetting(database, MAIL_FOLDER_SETTING_KEY)).toBeNull()
    const remainingIds = listInboxItems(database).map((item) => item.id)
    expect(remainingIds).toEqual(['real-inbox-1'])
    const afterClear = cards.list()
    const remainingCards = [...afterClear.waiting, ...afterClear.dismissed].map((card) => card.id)
    expect(remainingCards).toEqual([addedCard.card.id])
    for (const id of sampleCardIds) expect(remainingCards).not.toContain(id)

    // Idempotent: a second clear changes nothing and reports not cleared.
    expect(sample.clear()).toEqual({ cleared: false })
    expect(listInboxItems(database).map((item) => item.id)).toEqual(['real-inbox-1'])
  })

  it('reseeds fresh after a clear: new files, dates, baseline and cards', async () => {
    let current = now
    const cards = createInboxCardsApi(database, { now: () => current })
    const sample = createSampleDeskApi(database, directory, dataSource, () => current, cards, {})
    const first = sample.use()
    const firstCardIds = getSetting(database, 'sample_card_ids')
    expect(sample.clear()).toEqual({ cleared: true })

    current = new Date('2026-12-13T09:30:00.000Z')
    const second = sample.use()
    expect(second.path).toBe(first.path)
    expect(existsSync(join(second.path, 'sample-workbook.csv'))).toBe(true)
    expect(getSetting(database, 'sample_card_ids')).not.toBe(firstCardIds)
    const reseeded = cards.list()
    expect([...reseeded.waiting, ...reseeded.dismissed]).toHaveLength(3)

    const document = await readCalendarDocument({
      path: getCalendarPath(database) ?? '',
      now: current.getTime(),
    })
    expect(document.generatedAt).toBe(current.getTime())

    const read = readMailFolderReported(sampleMailFolderOf(second.path))
    expect(read.messages).toHaveLength(3)
    for (const message of read.messages) {
      expect(message.dateTs).toBeGreaterThan((current.getTime() - 24 * 3_600_000) / 1000)
    }

    const brief = await readWorkbookDelta({
      db: database,
      dataSourcePath: second.path,
      now: current.getTime(),
      readOnly: true,
    })
    expect(brief.status).toBe('ok')
    if (brief.status !== 'ok' || !('mode' in brief))
      throw new Error('expected a mapped sample delta')
    expect(brief.delta.added).toHaveLength(1)
    expect(brief.delta.changed).toHaveLength(1)
    expect(brief.delta.removed).toHaveLength(1)
  })
})
