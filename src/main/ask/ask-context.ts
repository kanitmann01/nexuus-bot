import { basename, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { isMappedDeltaResult } from '../../shared/workbook'
import { CalendarFileError, readCalendarEventsSync } from '../calendar/calendar-file'
import { getCalendarPath } from '../calendar/calendar-store'
import type { DatabaseHandle } from '../database/database'
import { listInboxItems } from '../database/inbox-repository'
import { isSampleDataSource, isSampleInboxItemId } from '../sample-desk'
import { readWorkbookDelta, WorkbookDeltaError } from '../workbook/workbook-delta-service'
import { legacyRowLine, mappedRowLine, workbookSourceName } from '../workbook/workbook-format'

/** Local read failures a context gather may tolerate; anything else is a bug and must surface. */
export const isAskContextError = (error: unknown): boolean =>
  error instanceof WorkbookDeltaError ||
  error instanceof CalendarFileError ||
  error instanceof Database.SqliteError

/**
 * Maximum UTF-8 bytes of one workbook row line or one inbox body in the ask prompt.
 * The row and item caps bound the count; this bounds the size of any single entry so a
 * 20 MB CSV cell or inbox body cannot blow the prompt on its own.
 */
export const MAX_ASK_CONTEXT_ENTRY_BYTES = 4 * 1024
/** The one fallback source name, shared with the store reader. */
export const SOURCE_NAME_UNAVAILABLE = 'Source name unavailable'
const ELLIPSIS = '…'
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

/** Deterministically keeps at most `max` UTF-8 bytes, ending a cut entry with an ellipsis. */
export const truncateBytes = (text: string, max = MAX_ASK_CONTEXT_ENTRY_BYTES): string => {
  const bytes = encoder.encode(text)
  if (bytes.length <= max) return text
  const marker = encoder.encode(ELLIPSIS).length
  for (let end = max - marker; end > 0; end--) {
    try {
      return decoder.decode(bytes.subarray(0, end)) + ELLIPSIS
    } catch {
      // The cut landed inside a multi-byte character; back off one byte.
    }
  }
  return ELLIPSIS
}

/**
 * Formats decimal integer cents without converting them to a Number, so amounts above
 * Number.MAX_SAFE_INTEGER keep every digit. Input is validated as /^-?\d+$/ upstream.
 */
const money = (cents: string): string => {
  if (!/^-?\d+$/.test(cents)) return cents
  const negative = cents.startsWith('-') && /[1-9]/.test(cents)
  const digits = cents.replace(/^-/, '').replace(/^0+(?=\d)/, '')
  const padded = digits.padStart(3, '0')
  const whole = padded.slice(0, -2)
  const fraction = padded.slice(-2)
  return `${negative ? '-' : ''}$${whole}.${fraction}`
}

export const gatherAskContext = async ({
  database,
  dataSourcePath,
}: {
  database: DatabaseHandle
  dataSourcePath: string
}): Promise<{ text: string; sources: { name: string }[] }> => {
  const lines: string[] = []
  try {
    if (isSampleDataSource(database, dataSourcePath)) {
      lines.push(
        "SAMPLE DATA: the workbook and inbox below belong to a sample desk, not the user's real work. Never present them as real.",
      )
    }
  } catch (error) {
    if (!isAskContextError(error)) throw error
    // An unreadable meta table is not a reason to lose the rest of the context.
  }
  const sources: { name: string }[] = []
  const seen = new Set<string>()
  const addSource = (identity: string, name: string): void => {
    if (seen.has(identity)) return
    seen.add(identity)
    sources.push({ name })
  }

  // Each source is isolated: a tolerated read failure in one must not hide the other.
  try {
    const workbook = await readWorkbookDelta({
      db: database,
      dataSourcePath,
      now: Date.now(),
      readOnly: true,
    })
    if (workbook.status === 'ok') {
      const rows = isMappedDeltaResult(workbook)
        ? [
            ...workbook.delta.added.map((row) => truncateBytes(mappedRowLine(row))),
            ...workbook.delta.changed.map((change) =>
              truncateBytes(
                `${mappedRowLine(change.after)} | changed | was ${mappedRowLine(change.before)}`,
              ),
            ),
            ...workbook.delta.removed.map((row) =>
              truncateBytes(`${mappedRowLine(row)} | removed`),
            ),
          ].slice(0, 50)
        : [
            ...workbook.delta.added.map((row) => truncateBytes(legacyRowLine(row))),
            ...workbook.delta.changed.map((change) =>
              truncateBytes(
                `${change.after.id} | changed | ${change.before.text} (${money(change.before.amountCents)}) -> ${change.after.text} (${money(change.after.amountCents)})`,
              ),
            ),
            ...workbook.delta.removed.map((row) => truncateBytes(legacyRowLine(row, 'removed'))),
          ].slice(0, 50)
      if (rows.length) {
        lines.push(...rows)
        const name = workbookSourceName(database, dataSourcePath)
        addSource(`workbook:${resolve(dataSourcePath)}:${name}`, name)
      }
    }
  } catch (error) {
    if (!isAskContextError(error)) throw error
    // An unsuccessful workbook read is not a consumed source.
  }

  try {
    const calendarPath = getCalendarPath(database)
    if (calendarPath !== null) {
      const events = readCalendarEventsSync({ path: calendarPath, now: Date.now(), limit: 20 })
      for (const event of events) {
        const at = new Date(event.startsAt).toISOString().slice(0, 16).replace('T', ' ')
        lines.push(
          truncateBytes(`${at} | ${event.summary}${event.location ? ` @ ${event.location}` : ''}`),
        )
      }
      if (events.length) {
        addSource(`calendar:${resolve(calendarPath)}`, basename(calendarPath) || 'Calendar')
      }
    }
  } catch (error) {
    if (!isAskContextError(error)) throw error
    // An unreadable calendar is not a consumed source.
  }

  try {
    for (const item of listInboxItems(database)
      .filter((entry) => !entry.read && !isSampleInboxItemId(entry.id))
      .slice(0, 20)) {
      const title = item.title.trim()
      lines.push(`${title} - ${truncateBytes(item.body)}`)
      addSource(`inbox:${item.id}`, title || SOURCE_NAME_UNAVAILABLE)
    }
  } catch (error) {
    if (!isAskContextError(error)) throw error
    // An unsuccessful inbox read is not a consumed source.
  }
  // One pointer at more of the stores, only when there are highlights to point
  // past: an empty context stays empty, so its existing contract does not
  // change. Every store read is capped, so the pointer never promises "in full".
  if (lines.length > 0)
    lines.push('These are highlights; call read-store to read more from any store.')
  return { text: lines.join('\n'), sources }
}
