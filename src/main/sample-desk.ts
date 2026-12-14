import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { inArray } from 'drizzle-orm'
import type { WorkbookRow } from '../shared/workbook'
import type { DataSourceApi } from './data-source'
import type { DatabaseHandle } from './database/database'
import { inboxItems } from './database/schema'
import {
  DATA_SOURCE_SETTING_KEY,
  getSetting,
  isSampleDataActive,
  SAMPLE_DATA_SETTING_KEY,
  SAMPLE_DESK_SEEDED_SETTING_KEY,
  setSetting,
} from './database/settings-repository'
import { hasSnapshots, saveSnapshotIfChanged } from './database/workbook-snapshot-repository'
import type { InboxCardsApi } from './inbox/inbox-card-service'

/** The folder under the app data directory that holds the sample workbook. */
const SAMPLE_DESK_FOLDER = 'sample-desk'

/** The source name every seeded sample inbox item and row carries. */
const SAMPLE_SOURCE = 'Sample'

/** Fixed ids, so clearing removes exactly what seeding wrote and nothing else. */
const SAMPLE_INBOX_IDS = [
  'sample-inbox-renewal',
  'sample-inbox-invoice',
  'sample-inbox-planning',
] as const

const DAY_MS = 86_400_000

/** The sample folder the flag refers to, so labelling never trusts the flag alone. */
const SAMPLE_SOURCE_SETTING_KEY = 'sample_source_path'

/** What the desk read before the sample, restored when the sample is cleared. */
const SAMPLE_PREVIOUS_SOURCE_SETTING_KEY = 'sample_previous_source_path'

/** Set once the sample suggestion cards have been written, so a clear is never undone by a re-seed. */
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

const SAMPLE_ROWS: readonly WorkbookRow[] = [
  {
    id: 'nw-1042',
    text: 'Northwind renewal',
    amountCents: '1250000',
    updatedAt: '2026-12-08T09:00:00.000Z',
  },
  {
    id: 'ac-2201',
    text: 'Acme expansion',
    amountCents: '480000',
    updatedAt: '2026-12-07T14:30:00.000Z',
  },
  {
    id: 'gl-3300',
    text: 'Globex pilot',
    amountCents: '96000',
    updatedAt: '2026-12-09T08:15:00.000Z',
  },
]

/**
 * Yesterday's picture of the same workbook, so the sample desk has something to
 * compare against and shows real added/changed/removed lines instead of the
 * blank first-read state.
 */
const SAMPLE_BASELINE: readonly WorkbookRow[] = [
  {
    id: 'nw-1042',
    text: 'Northwind renewal',
    amountCents: '1180000',
    updatedAt: '2026-12-06T09:00:00.000Z',
  },
  {
    id: 'ac-2201',
    text: 'Acme expansion',
    amountCents: '480000',
    updatedAt: '2026-12-07T14:30:00.000Z',
  },
  {
    id: 'old-9001',
    text: 'Contoso renewal (lost)',
    amountCents: '350000',
    updatedAt: '2026-12-01T10:00:00.000Z',
  },
]

const csvCell = (value: string): string =>
  /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value

/** The sample workbook in the exact header the desk reads. */
const sampleWorkbookCsv = (): string =>
  [
    'id,text,amount_cents,updated_at',
    ...SAMPLE_ROWS.map((row) =>
      [row.id, row.text, row.amountCents, row.updatedAt].map(csvCell).join(','),
    ),
  ].join('\n') + '\n'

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

/** The operations the setup modal and the desk use for the sample data. */
export interface SampleDeskApi {
  /** Writes (once) and selects the sample desk. Returns its folder. */
  use(): { path: string; active: boolean }
  /** Removes the seeded rows and drops the sample flag; a no-op when inactive. */
  clear(): { cleared: boolean }
  /** True only while the flag is set AND the desk actually reads the sample folder. */
  isActive(): boolean
}

/**
 * The sample desk is a real folder with a real workbook plus a few inbox lines,
 * so every surface reads it through the ordinary paths. It is only ever
 * activated by an explicit choice, and it is labelled everywhere it shows.
 */
/**
 * True only when the sample flag is set AND `path` is the folder it was set
 * for. The brief and the ask context both use this one answer.
 */
export const isSampleDataSource = (
  database: Pick<DatabaseHandle, 'orm'>,
  path: string,
): boolean => {
  const source = getSetting(database, SAMPLE_SOURCE_SETTING_KEY)
  return isSampleDataActive(database) && source !== null && resolve(source) === resolve(path)
}

export const createSampleDeskApi = (
  database: DatabaseHandle,
  dataDirectory: string,
  dataSource: Pick<DataSourceApi, 'get'>,
  now: () => Date = () => new Date(),
  inboxCards?: InboxCardsApi | undefined,
): SampleDeskApi => {
  const folder = resolve(join(dataDirectory, SAMPLE_DESK_FOLDER))

  const isActive = (): boolean => isSampleDataSource(database, dataSource.get().path)

  return {
    use: () => {
      mkdirSync(folder, { recursive: true })
      const workbook = join(folder, 'workbook.csv')
      if (!existsSync(workbook)) writeFileSync(workbook, sampleWorkbookCsv(), 'utf8')
      // Every database write lands together: a half-seeded sample is never labelled.
      database.orm.transaction((orm) => {
        const transaction = { orm }
        if (!hasSnapshots(transaction, folder)) {
          saveSnapshotIfChanged(
            transaction,
            now().getTime() - DAY_MS - 1000,
            [...SAMPLE_BASELINE],
            folder,
          )
        }
        if (getSetting(transaction, SAMPLE_DESK_SEEDED_SETTING_KEY) !== '1') {
          orm.insert(inboxItems).values(sampleInboxItems(now())).onConflictDoNothing().run()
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
      })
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
      // One transaction: the rows, the flag and the restored folder land together.
      database.orm.transaction((orm) => {
        const transaction = { orm }
        const current = getSetting(transaction, DATA_SOURCE_SETTING_KEY)
        if (current !== null && resolve(current) === folder) {
          setSetting(
            transaction,
            DATA_SOURCE_SETTING_KEY,
            getSetting(transaction, SAMPLE_PREVIOUS_SOURCE_SETTING_KEY) ?? dataDirectory,
          )
        }
        orm
          .delete(inboxItems)
          .where(inArray(inboxItems.id, [...SAMPLE_INBOX_IDS]))
          .run()
        setSetting(transaction, SAMPLE_DATA_SETTING_KEY, '0')
      })
      return { cleared: true }
    },
    isActive,
  }
}
