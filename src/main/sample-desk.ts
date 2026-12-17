import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { inArray } from 'drizzle-orm'
import { MAIL_THREAD_ITEM_PREFIX } from '../shared/mail'
import type { WorkbookRoleColumns } from '../shared/workbook'
import { ASK_SOURCE_EPOCH_KEY } from './ask/ask-source-policy'
import { clearCalendarPath, getCalendarPath, setCalendarPath } from './calendar/calendar-store'
import type { DataSourceApi } from './data-source'
import type { DatabaseHandle } from './database/database'
import { inboxItems } from './database/schema'
import {
  DATA_SOURCE_SETTING_KEY,
  defaultMailFolder,
  deleteSetting,
  getSetting,
  isSampleDataActive,
  MAIL_DISCONNECTED_SETTING_KEY,
  MAIL_FOLDER_SETTING_KEY,
  requiresLocalGeneration,
  SAMPLE_DATA_SETTING_KEY,
  SAMPLE_DESK_SEEDED_SETTING_KEY,
  SAMPLE_SOURCE_SETTING_KEY,
  setSetting,
} from './database/settings-repository'
import {
  clearSnapshots,
  hasSnapshots,
  saveSnapshotIfChanged,
} from './database/workbook-snapshot-repository'
import type { InboxCardsApi } from './inbox/inbox-card-service'
import { readMailFolderReported } from './mail/mail-core'
import {
  clearWorkbookMapping,
  parseCsvGrid,
  projectMappedRows,
  setWorkbookMapping,
} from './workbook/workbook-mapping'

/** The folder under the app data directory that holds the sample desk. */
const SAMPLE_DESK_FOLDER = 'sample-desk'

/** File names inside the sample folder; every name says sample. */
const SAMPLE_WORKBOOK_FILE = 'sample-workbook.csv'
const SAMPLE_CALENDAR_FILE = 'sample-calendar.json'
const SAMPLE_MAIL_FOLDER = 'sample-mail'

/** The source name every seeded sample inbox item and row carries. */
const SAMPLE_SOURCE = 'Sample'

/** Fixed ids, so clearing removes exactly what seeding wrote and nothing else. */
const SAMPLE_INBOX_IDS = [
  'sample-inbox-renewal',
  'sample-inbox-invoice',
  'sample-inbox-planning',
] as const

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

/** The body-only sentinel: proofs check it never reaches a card, prompt or trail row. */
const SAMPLE_MAIL_BODY_SENTINEL = 'SAMPLE-MAIL-BODY-SENTINEL-283'

/** What the desk read before the sample, restored when the sample is cleared. */
const SAMPLE_PREVIOUS_SOURCE_SETTING_KEY = 'sample_previous_source_path'

/** Set once the sample suggestion cards have been written. Reset by a clear, so reseeding is fresh. */
const SAMPLE_CARDS_SEEDED_SETTING_KEY = 'sample_cards_seeded'

/** The recorded ids of the seeded sample cards: clearing removes exactly these, never real cards. */
const SAMPLE_CARD_IDS_SETTING_KEY = 'sample_card_ids'

/** The three labelled sample suggestion cards, seeded through the ordinary card store. */
const sampleSuggestionCards = () =>
  [
    {
      kind: 'suggestion',
      origin: 'sample',
      title: 'Sample data: tidy the Northwind note',
      body: 'Sample data: this is a sample suggestion, not your real work. Try accepting, dismissing, editing or snoozing it.',
      actionLabel: 'Accept suggestion',
    },
    {
      kind: 'suggestion',
      origin: 'sample',
      title: 'Sample data: review the sample invoice',
      body: 'Sample data: a second sample suggestion so the daily cap and New marker have something honest to show.',
      actionLabel: 'Accept suggestion',
    },
    {
      kind: 'suggestion',
      origin: 'sample',
      title: 'Sample data: plan the sample Thursday call',
      body: 'Sample data: a third sample suggestion. Dismiss it and restore it from the dismissed shelf within 30 days.',
      actionLabel: 'Accept suggestion',
    },
  ] as const

/** The five saved mapping roles for the sample sales sheet (sheet null for CSV). */
const SAMPLE_COLUMNS: WorkbookRoleColumns = {
  deal: 'Deal',
  region: 'Region',
  stage: 'Stage',
  amount: 'Amount',
  close: 'Close date',
}

interface SampleDeal {
  readonly deal: string
  readonly region: string
  readonly stage: string
  readonly amount: string
  /** Days from the seed instant; the close date reads as that calendar day. */
  readonly closeInDays: number
  readonly owner: string
}

/**
 * The current sample sales rows. Against the baseline below, the first brief
 * shows one added (Globex), one changed (Northwind, same deal and close, new
 * amount) and one removed (Contoso).
 */
const SAMPLE_CURRENT_DEALS: readonly SampleDeal[] = [
  {
    deal: 'Northwind renewal',
    region: 'North',
    stage: 'Proposal',
    amount: '12500',
    closeInDays: 10,
    owner: 'Sample Owner',
  },
  {
    deal: 'Acme expansion',
    region: 'West',
    stage: 'Discovery',
    amount: '4800',
    closeInDays: 12,
    owner: 'Sample Owner',
  },
  {
    deal: 'Globex pilot',
    region: 'Central',
    stage: 'Qualification',
    amount: '9600',
    closeInDays: 15,
    owner: 'Sample Owner',
  },
]

/** Yesterday's picture of the same sheet, captured as the mapped baseline snapshot. */
const SAMPLE_BASELINE_DEALS: readonly SampleDeal[] = [
  {
    deal: 'Northwind renewal',
    region: 'North',
    stage: 'Proposal',
    amount: '11800',
    closeInDays: 10,
    owner: 'Sample Owner',
  },
  {
    deal: 'Acme expansion',
    region: 'West',
    stage: 'Discovery',
    amount: '4800',
    closeInDays: 12,
    owner: 'Sample Owner',
  },
  {
    deal: 'Contoso pilot',
    region: 'Central',
    stage: 'Qualification',
    amount: '3500',
    closeInDays: 8,
    owner: 'Sample Owner',
  },
]

const csvCell = (value: string): string =>
  /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value

const closeDateOf = (deal: SampleDeal, seedNow: Date): string =>
  new Date(seedNow.getTime() + deal.closeInDays * DAY_MS).toISOString().slice(0, 10)

/** A sample sales sheet: the six sample columns, of which five are mapped. */
const sampleSalesCsv = (deals: readonly SampleDeal[], seedNow: Date): string =>
  [
    'Deal,Region,Stage,Amount,Close date,Owner',
    ...deals.map((deal) =>
      [deal.deal, deal.region, deal.stage, deal.amount, closeDateOf(deal, seedNow), deal.owner]
        .map(csvCell)
        .join(','),
    ),
    '',
  ].join('\n')

/**
 * The baseline as mapped snapshot rows, read through the same CSV grid and
 * mapping projection the ordinary baseline capture uses, so the stored shape
 * is exactly what a real first capture would write.
 */
const sampleBaselineRows = (seedNow: Date) => {
  const projected = projectMappedRows(
    parseCsvGrid(sampleSalesCsv(SAMPLE_BASELINE_DEALS, seedNow)),
    SAMPLE_COLUMNS,
  )
  if (!projected.ok) throw new Error(`Sample baseline does not read: ${projected.reason}`)
  return projected.rows
}

const atHoursFrom = (seedNow: Date, hours: number): string =>
  new Date(seedNow.getTime() + hours * HOUR_MS).toISOString()

/** The sample calendar flow document: generated now, three events, one overlapping pair. */
const sampleCalendarJson = (seedNow: Date): string =>
  `${JSON.stringify(
    {
      generatedAt: seedNow.toISOString(),
      events: [
        {
          id: 'sample-calendar-northwind',
          subject: 'Sample: Northwind renewal call',
          start: atHoursFrom(seedNow, 2),
          end: atHoursFrom(seedNow, 3),
          location: 'Sample office',
          attendees: ['Sample Person A', 'Sample Person B'],
        },
        {
          id: 'sample-calendar-acme',
          subject: 'Sample: Acme expansion check-in',
          start: atHoursFrom(seedNow, 2.5),
          end: atHoursFrom(seedNow, 3.5),
          location: 'Sample office',
          attendees: 4,
        },
        {
          id: 'sample-calendar-planning',
          subject: 'Sample: planning review',
          start: atHoursFrom(seedNow, 26),
          end: atHoursFrom(seedNow, 27),
          attendees: [],
        },
      ],
    },
    null,
    2,
  )}\n`

interface SampleMail {
  readonly file: string
  readonly subject: string
  /** Hours before the seed instant; recent enough for the mail digest window. */
  readonly hoursAgo: number
}

/** The three sample messages. Subjects double as the mail thread keys the watch files. */
const SAMPLE_MAILS: readonly SampleMail[] = [
  { file: 'sample-mail-1.eml', subject: 'Sample mail: Northwind renewal timing', hoursAgo: 1 },
  { file: 'sample-mail-2.eml', subject: 'Sample mail: invoice question', hoursAgo: 5 },
  { file: 'sample-mail-3.eml', subject: 'Sample mail: Thursday planning', hoursAgo: 20 },
]

/**
 * One sample message file. The blank line after the headers is required by the
 * mail parser (a file with no separator counts unparsed), and the sentinel
 * lives only in the body, which the parser never reads.
 */
const sampleEml = (mail: SampleMail, seedNow: Date, index: number): string => {
  const headers = [
    `Message-ID: <sample-mail-${index + 1}@example.invalid>`,
    'From: Sample Sender <sample-sender@example.invalid>',
    'To: Sample Recipient <sample-recipient@example.invalid>',
    `Subject: ${mail.subject}`,
    `Date: ${new Date(seedNow.getTime() - mail.hoursAgo * HOUR_MS).toUTCString()}`,
  ]
  return `${headers.join('\n')}\n\nSample mail body. ${SAMPLE_MAIL_BODY_SENTINEL}\n`
}

/** The inbox item id the mail watch files one sample thread under. */
const sampleMailThreadItemIds = (): string[] =>
  SAMPLE_MAILS.map((mail) => `${MAIL_THREAD_ITEM_PREFIX}${mail.subject.trim() || '(no subject)'}`)

/** Reserved identities, not titles: edited samples stay local, real labels may overlap. */
const sampleItemIds = [...SAMPLE_INBOX_IDS, ...sampleMailThreadItemIds()]
export const isSampleInboxItemId = (id: string): boolean => sampleItemIds.includes(id)

const sampleInboxItems = (now: Date) => {
  const at = (minutesAgo: number): Date => new Date(now.getTime() - minutesAgo * 60_000)
  return [
    {
      id: SAMPLE_INBOX_IDS[0],
      title: 'Renewal call moved to Thursday',
      body: 'Northwind asked to move the renewal call. Nothing is booked yet.',
      source: SAMPLE_SOURCE,
      receivedAt: at(12),
      read: false,
    },
    {
      id: SAMPLE_INBOX_IDS[1],
      title: 'Invoice 1042 needs a decision',
      body: 'The invoice is larger than last month. Approve it or ask for a breakdown.',
      source: SAMPLE_SOURCE,
      receivedAt: at(48),
      read: false,
    },
    {
      id: SAMPLE_INBOX_IDS[2],
      title: 'Planning at 11:00',
      body: 'A calendar event written as a sample inbox line.',
      source: SAMPLE_SOURCE,
      receivedAt: at(90),
      read: false,
    },
  ]
}

/** Writes one file by temp-write plus rename, so a reader never sees a half file. */
const writeFileAtomically = (path: string, content: string): void => {
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, content, 'utf8')
  renameSync(temp, path)
}

/** The operations the setup modal, the strip and the desk use for the sample data. */
export interface SampleDeskApi {
  /** Writes (once) and selects the sample desk. Returns its folder. */
  use(): { path: string; active: boolean }
  /** Removes exactly what seeding wrote; a no-op when inactive. Idempotent and retry-safe. */
  clear(): { cleared: boolean }
  /** True only while the flag is set AND the desk actually reads the sample folder. */
  isActive(): boolean
}

/**
 * True only when the sample flag is set AND `path` is the folder it was set
 * for. Main-process consumers (the brief, the work view, the ask context and
 * the workbook connect flow) call this helper directly with the database and
 * the candidate path; the renderer uses the work-view `sample` flag instead,
 * which the work view composes from this same helper in the main process.
 */
export const isSampleDataSource = (
  database: Pick<DatabaseHandle, 'orm'>,
  path: string,
): boolean => {
  const source = getSetting(database, SAMPLE_SOURCE_SETTING_KEY)
  return isSampleDataActive(database) && source !== null && resolve(source) === resolve(path)
}

/**
 * A printable artifact must not silently describe a demo as real. Incomplete
 * markers refuse the selection, and a demo transition retires an old approval.
 * This opaque identity is used only for comparison in main.
 */
export const presentationSourceIdentity = (database: DatabaseHandle): string | null => {
  try {
    const source = getSetting(database, SAMPLE_SOURCE_SETTING_KEY)
    if (isSampleDataActive(database)) {
      if (!source || !isAbsolute(source)) return null
    } else if (requiresLocalGeneration(database)) return null
    return JSON.stringify([getSetting(database, ASK_SOURCE_EPOCH_KEY), source])
  } catch {
    return null
  }
}

/** Re-selecting a generated file after Clear does not make it a real record. */
export const isGeneratedSampleFile = (
  database: DatabaseHandle,
  kind: 'calendar' | 'workbook',
  file: string,
): boolean => {
  const reserved = join(dirname(database.sqlite.name), SAMPLE_DESK_FOLDER)
  const name = kind === 'calendar' ? SAMPLE_CALENDAR_FILE : SAMPLE_WORKBOOK_FILE
  return relative(join(reserved, name), file) === ''
}

/** A real workbook may still coexist with the selected demo calendar. */
export const isSampleCalendarFile = (
  database: Pick<DatabaseHandle, 'orm'>,
  path: string | null,
): boolean => {
  const source = getSetting(database, SAMPLE_SOURCE_SETTING_KEY)
  return (
    path !== null &&
    isSampleDataActive(database) &&
    source !== null &&
    relative(join(source, SAMPLE_CALENDAR_FILE), path) === ''
  )
}

/**
 * The sample desk is a real folder with a real mapped workbook, a calendar
 * flow file and a mail folder, so every surface reads it through the ordinary
 * paths. It is only ever activated by an explicit choice, and it is labelled
 * everywhere it shows. Calendar and mail wiring happen only when the real
 * source is unset (never over a stored path, an env override, or a populated
 * default OneDrive folder); the workbook is an explicit choice that remembers
 * the folder it replaced.
 *
 * Source transition callbacks run only after the sample settings commit.
 */
export const isSampleMailFolder = (
  database: Pick<DatabaseHandle, 'orm'>,
  path: string | null,
): boolean => {
  const source = getSetting(database, SAMPLE_SOURCE_SETTING_KEY)
  return (
    path !== null &&
    source !== null &&
    isSampleDataActive(database) &&
    relative(join(source, SAMPLE_MAIL_FOLDER), path) === ''
  )
}

type SampleSourceChanges = { workbook: boolean; calendar: boolean; mail: boolean }

export const createSampleDeskApi = (
  database: DatabaseHandle,
  dataDirectory: string,
  dataSource: Pick<DataSourceApi, 'get'>,
  now: () => Date = () => new Date(),
  inboxCards?: InboxCardsApi | undefined,
  env: NodeJS.ProcessEnv = process.env,
  onCleared?: ((changed: SampleSourceChanges) => void) | undefined,
  onActivated?: ((changed: SampleSourceChanges) => void) | undefined,
): SampleDeskApi => {
  const folder = resolve(join(dataDirectory, SAMPLE_DESK_FOLDER))
  const workbookPath = join(folder, SAMPLE_WORKBOOK_FILE)
  const calendarPath = join(folder, SAMPLE_CALENDAR_FILE)
  const mailFolder = join(folder, SAMPLE_MAIL_FOLDER)

  const isActive = (): boolean => isSampleDataSource(database, dataSource.get().path)

  /**
   * True when a stored path sits inside the sample folder. Case folds only on
   * win32, where folder names are case-insensitive; on a case-sensitive file
   * system a distinct path that differs only by case is a different folder
   * and must never be treated as the sample folder.
   */
  const insideSampleFolder = (path: string): boolean => {
    const fold = (value: string): string =>
      process.platform === 'win32' ? value.toLowerCase() : value
    const target = fold(resolve(path))
    const root = fold(folder)
    return target === root || target.startsWith(`${root}${sep}`)
  }

  /**
   * Whether the sample mail folder may be wired: no stored choice, no env
   * override, and the default OneDrive folder holds no messages yet. A default
   * folder that exists but cannot be read also blocks wiring, so an unreadable
   * real folder is never silently replaced.
   */
  const mayWireSampleMail = (): boolean => {
    if (getSetting(database, MAIL_DISCONNECTED_SETTING_KEY) === '1') return false
    const stored = getSetting(database, MAIL_FOLDER_SETTING_KEY)
    if (stored !== null && stored.trim() !== '') return false
    if ((env.NEXUUS_MAIL_FOLDER ?? '').trim() !== '') return false
    const fallback = defaultMailFolder(env)
    if (fallback === null || !existsSync(fallback)) return true
    try {
      const read = readMailFolderReported(fallback)
      return read.messages.length === 0 && read.unparsed === 0
    } catch {
      return false
    }
  }

  return {
    use: () => {
      const seedNow = now()
      mkdirSync(mailFolder, { recursive: true })
      const fresh = getSetting(database, SAMPLE_DESK_SEEDED_SETTING_KEY) !== '1'
      const filesMissing =
        !existsSync(workbookPath) ||
        !existsSync(calendarPath) ||
        SAMPLE_MAILS.some((mail) => !existsSync(join(mailFolder, mail.file)))
      if (fresh || filesMissing) {
        writeFileAtomically(workbookPath, sampleSalesCsv(SAMPLE_CURRENT_DEALS, seedNow))
        writeFileAtomically(calendarPath, sampleCalendarJson(seedNow))
        SAMPLE_MAILS.forEach((mail, index) => {
          writeFileAtomically(join(mailFolder, mail.file), sampleEml(mail, seedNow, index))
        })
      }
      const baseline = fresh ? sampleBaselineRows(seedNow) : null
      // Wiring decisions are read before the transaction and applied after it:
      // the calendar and mail stores take the full handle, and each decision is
      // recomputed on every use(), so a crash between the steps self-heals.
      const wireCalendar = getCalendarPath(database) === null
      const wireMail = mayWireSampleMail()
      // Every database write lands together: a half-seeded sample is never labelled.
      database.orm.transaction((orm) => {
        const transaction = { orm }
        setWorkbookMapping(
          transaction,
          folder,
          { filePath: workbookPath, sheet: null, columns: SAMPLE_COLUMNS },
          seedNow,
        )
        if (!hasSnapshots(transaction, folder) && baseline !== null) {
          saveSnapshotIfChanged(transaction, seedNow.getTime() - DAY_MS - 1000, baseline, folder)
        }
        if (getSetting(transaction, SAMPLE_DESK_SEEDED_SETTING_KEY) !== '1') {
          orm.insert(inboxItems).values(sampleInboxItems(seedNow)).onConflictDoNothing().run()
          setSetting(transaction, SAMPLE_DESK_SEEDED_SETTING_KEY, '1')
        }
        const current = getSetting(transaction, DATA_SOURCE_SETTING_KEY)
        if (current === null || resolve(current) !== folder) {
          // Remember where to return to; the default folder when nothing was stored.
          setSetting(transaction, SAMPLE_PREVIOUS_SOURCE_SETTING_KEY, current ?? dataDirectory)
        }
        setSetting(transaction, SAMPLE_SOURCE_SETTING_KEY, folder)
        setSetting(transaction, DATA_SOURCE_SETTING_KEY, folder)
        setSetting(transaction, SAMPLE_DATA_SETTING_KEY, '1')
        setSetting(transaction, ASK_SOURCE_EPOCH_KEY, randomUUID())
      })
      if (wireCalendar) setCalendarPath(database, calendarPath)
      if (wireMail) setSetting(database, MAIL_FOLDER_SETTING_KEY, mailFolder)
      // The three sample suggestion cards seed once through the ordinary store.
      // seedBatch records their random ids and the seeded flag inside the same
      // transaction as the inserts, so a crash mid-seed leaves neither cards
      // nor a record behind; clearing later removes exactly the recorded ids.
      if (inboxCards && getSetting(database, SAMPLE_CARDS_SEEDED_SETTING_KEY) !== '1') {
        inboxCards.seedBatch(sampleSuggestionCards(), (ids) => {
          setSetting(database, SAMPLE_CARD_IDS_SETTING_KEY, JSON.stringify(ids))
          setSetting(database, SAMPLE_CARDS_SEEDED_SETTING_KEY, '1')
        })
      }
      onActivated?.({ workbook: true, calendar: wireCalendar, mail: wireMail })
      return { path: folder, active: true }
    },
    clear: () => {
      if (!isSampleDataActive(database)) return { cleared: false }
      // Exactly the recorded sample card ids go; real cards are never touched.
      if (inboxCards) {
        const raw = getSetting(database, SAMPLE_CARD_IDS_SETTING_KEY)
        if (raw !== null) {
          try {
            const ids: unknown = JSON.parse(raw)
            if (Array.isArray(ids)) {
              inboxCards.deleteByIds(ids.filter((id): id is string => typeof id === 'string'))
            }
          } catch {
            // A damaged record clears no cards rather than guessing by origin.
          }
        }
      }
      // The recorded cards are already gone at this point (deleted above,
      // outside the transaction below). Files leave next: if folder removal
      // fails, the sample stays active with its cards gone, and the seeded
      // flag still standing prevents a reseed between the failure and the
      // retry. That inconsistency is transient and loses no real data: a
      // retry of clear re-runs the whole clear, the card deletion and the
      // folder removal are idempotent, and the retry then lands the rest.
      rmSync(folder, { recursive: true, force: true })
      const calendar = getCalendarPath(database)
      const removedCalendar = calendar !== null && insideSampleFolder(calendar)
      if (removedCalendar) clearCalendarPath(database)
      const mail = getSetting(database, MAIL_FOLDER_SETTING_KEY)
      const removedMail = mail !== null && mail.trim() !== '' && insideSampleFolder(mail)
      if (removedMail) {
        deleteSetting(database, MAIL_FOLDER_SETTING_KEY)
      }
      // One transaction: rows, mapping, snapshots, the restored folder and
      // every sample flag land together. All sample keys are deleted (not
      // zeroed), so selecting the sample again afterwards seeds fresh.
      let restoredWorkbook = false
      database.orm.transaction((orm) => {
        const transaction = { orm }
        const current = getSetting(transaction, DATA_SOURCE_SETTING_KEY)
        if (current !== null && resolve(current) === folder) {
          restoredWorkbook = true
          setSetting(
            transaction,
            DATA_SOURCE_SETTING_KEY,
            getSetting(transaction, SAMPLE_PREVIOUS_SOURCE_SETTING_KEY) ?? dataDirectory,
          )
        }
        clearWorkbookMapping(transaction, folder)
        clearSnapshots(transaction, folder)
        orm.delete(inboxItems).where(inArray(inboxItems.id, sampleItemIds)).run()
        deleteSetting(transaction, SAMPLE_DATA_SETTING_KEY)
        deleteSetting(transaction, SAMPLE_DESK_SEEDED_SETTING_KEY)
        deleteSetting(transaction, SAMPLE_CARDS_SEEDED_SETTING_KEY)
        deleteSetting(transaction, SAMPLE_CARD_IDS_SETTING_KEY)
        deleteSetting(transaction, SAMPLE_SOURCE_SETTING_KEY)
        deleteSetting(transaction, SAMPLE_PREVIOUS_SOURCE_SETTING_KEY)
        setSetting(transaction, ASK_SOURCE_EPOCH_KEY, randomUUID())
      })
      onCleared?.({ workbook: restoredWorkbook, calendar: removedCalendar, mail: removedMail })
      return { cleared: true }
    },
    isActive,
  }
}
