import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { win32 } from 'node:path'
import {
  cleanSlideText,
  type PresentationEvidence,
  type PresentationEvidenceGroup,
  type PresentationKind,
  presentationEvidenceSchema,
} from '../../shared/presentation'
import { isMappedRow, type SnapshotRow } from '../../shared/workbook'
import { readValidatedCalendarDocument } from '../calendar/calendar-file'
import { getCalendarPath } from '../calendar/calendar-store'
import type { DatabaseHandle } from '../database/database'
import {
  isGeneratedSampleFile,
  isSampleCalendarFile,
  isSampleDataSource,
  presentationSourceIdentity,
} from '../sample-desk'
import { readWorkbookEvidence, WorkbookDeltaError } from '../workbook/workbook-delta-service'

const CHOICE_LIMIT = 10

export interface EvidenceRead {
  readonly group: PresentationEvidenceGroup
  readonly isCurrent: () => boolean
}

const emptyRead = (
  kind: PresentationKind,
  state: Exclude<PresentationEvidenceGroup['state'], 'ready'>,
): EvidenceRead => ({
  group: { kind, state, available: 0, items: [] },
  isCurrent: () => false,
})

/** One projection per item. Flag every shortened field, in the picker and artifact. */
const excerpt = () => {
  let cut = false
  const text = (input: string, cap: number): string => {
    const prefix = input.slice(0, cap * 4 + 32)
    if (prefix.length < input.length) cut = true
    const clean = cleanSlideText(prefix.replace(/\p{Surrogate}$/u, ''))
    if (clean.length <= cap) return clean
    cut = true
    let length = 0
    let output = ''
    for (const character of clean) {
      if (length + character.length >= cap) break
      length += character.length
      output += character
    }
    return `${output.trimEnd()}…`
  }
  return { text, shortened: () => cut }
}

const displayAmount = (cents: string): string => {
  const negative = cents.startsWith('-')
  const digits = cents.replace(/^-?0*(?=\d)/u, '').padStart(3, '0')
  return `${negative && !/^0+$/u.test(digits) ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`
}

const workbookEvidence = (
  row: SnapshotRow,
  index: number,
  document: { fileName: string; sheet: string | null },
  sample: boolean,
): PresentationEvidence => {
  const part = excerpt()
  const mapped = isMappedRow(row)
  const details = {
    type: 'workbook' as const,
    stage: mapped ? part.text(row.stage.display, 28) || null : null,
    region: mapped ? part.text(row.region.display, 26) || null : null,
    amount: mapped
      ? part.text(row.amount.display || row.amount.canonical, 32) || null
      : part.text(displayAmount(row.amountCents), 32),
    close: mapped ? part.text(row.close.display, 26) || null : null,
  }
  const ordinal = `Record ${index + 1}`
  const locator = mapped
    ? [document.sheet && part.text(document.sheet, 45), ordinal].filter(Boolean).join(' · ')
    : [ordinal, part.text(row.id, 45)].filter(Boolean).join(' · ')
  return presentationEvidenceSchema.parse({
    id: randomUUID(),
    title: part.text(mapped ? row.deal.display : row.text || row.id, 78) || ordinal,
    fileName: part.text(win32.basename(document.fileName), 72) || 'Workbook file',
    locator,
    details,
    sample,
    excerpt: part.shortened(),
  })
}

const weekday = new Intl.DateTimeFormat('en', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
})
const time = new Intl.DateTimeFormat('en', {
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
})

const calendarEvidence = (
  event: { summary: string; allDay: boolean; startsAt: number },
  path: string,
  sample: boolean,
): PresentationEvidence => {
  const part = excerpt()
  const day = weekday.format(event.startsAt)
  const starts = event.allDay ? 'All day' : time.format(event.startsAt)
  return presentationEvidenceSchema.parse({
    id: randomUUID(),
    title: part.text(event.summary, 78) || 'Untitled event',
    fileName: part.text(win32.basename(path), 72) || 'Calendar file',
    locator: `${day} · ${starts}`,
    details: { type: 'calendar', day, time: starts },
    sample,
    excerpt: part.shortened(),
  })
}

const stamp = (path: string): string | null => {
  try {
    const stat = statSync(path, { bigint: true })
    return stat.isFile()
      ? [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
      : null
  } catch {
    return null
  }
}

/** No inbox, mail, memory or provider reads. A missing source never becomes a fact. */
export const createPresentationEvidenceReader =
  (deps: { database: DatabaseHandle; workbookFolder: () => string }) =>
  async (kind: PresentationKind, now: number): Promise<EvidenceRead> => {
    const { database } = deps
    const identity = presentationSourceIdentity(database)
    if (identity === null) return emptyRead(kind, 'unavailable')
    const sameProfile = () => presentationSourceIdentity(database) === identity
    if (kind === 'workbook') {
      const folder = deps.workbookFolder()
      try {
        const document = await readWorkbookEvidence(database, folder, CHOICE_LIMIT)
        const sample =
          isSampleDataSource(database, folder) ||
          isGeneratedSampleFile(database, kind, document.filePath)
        const isCurrent = () =>
          sameProfile() && deps.workbookFolder() === folder && document.isCurrent()
        if (!isCurrent()) return emptyRead(kind, 'unavailable')
        if (document.rows.length === 0) return emptyRead(kind, 'empty')
        return {
          group: {
            kind,
            state: 'ready',
            available: document.available,
            items: document.rows.map((row, index) =>
              workbookEvidence(row, index, document, sample),
            ),
          },
          isCurrent,
        }
      } catch (error) {
        if (error instanceof WorkbookDeltaError) {
          if (error.code === 'paused') return emptyRead(kind, 'paused')
          if (error.code === 'file_missing') return emptyRead(kind, 'missing')
        }
        return emptyRead(kind, 'unavailable')
      }
    }
    const path = getCalendarPath(database)
    if (path === null) return emptyRead(kind, 'missing')
    const fingerprint = stamp(path)
    if (fingerprint === null) return emptyRead(kind, 'unavailable')
    const sample =
      isSampleCalendarFile(database, path) || isGeneratedSampleFile(database, kind, path)
    const isCurrent = () =>
      sameProfile() && getCalendarPath(database) === path && stamp(path) === fingerprint
    try {
      const document = await readValidatedCalendarDocument({ path, now })
      if (!isCurrent()) return emptyRead(kind, 'unavailable')
      if (document.events.length === 0) return emptyRead(kind, 'empty')
      return {
        group: {
          kind,
          state: 'ready',
          available: document.events.length,
          items: document.events
            .slice(0, CHOICE_LIMIT)
            .map((event) => calendarEvidence(event, path, sample)),
        },
        isCurrent,
      }
    } catch {
      return emptyRead(kind, 'unavailable')
    }
  }
