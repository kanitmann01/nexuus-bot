import { type JSX, useCallback, useEffect, useState } from 'react'
import type { SourceFreshnessRow, SourceId, SourceState } from '../../shared/sources'
import { BUTTON } from './control-styles'

/** Plain words for every freshness state. Colour never carries the meaning alone. */
const STATE_WORDS: Record<SourceState, string> = {
  fresh: 'Fresh',
  stale: 'Stale',
  locked: 'Locked',
  unreadable: 'Unreadable',
  missing: 'Missing',
  'not-configured': 'Not set up',
  'never-read': 'Not read yet',
  paused: 'Paused',
}

const SOURCE_NAMES: Record<SourceId, string> = {
  workbook: 'Workbook',
  calendar: 'Calendar',
  mail: 'Mail',
}

const formatTime = (value: number): string =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' }).format(value)

/**
 * One row per source under the opening brief: the source name, its state in
 * words, when it was last read, and the source timestamp where there is one.
 * Each row has its own Read now, which is also how a packaged run can force
 * a poll without waiting for the interval.
 */
export function SourceFreshnessPanel(): JSX.Element | null {
  const [rows, setRows] = useState<readonly SourceFreshnessRow[]>([])
  const [busy, setBusy] = useState<SourceId | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    if (typeof window.desk.getSourceFreshness !== 'function') return
    try {
      const result = await window.desk.getSourceFreshness()
      if (result.ok) setRows(result.data.sources)
    } catch {
      // Keep the last rows; the next sources:changed event re-reads.
    }
  }, [])

  useEffect(() => {
    void refresh()
    if (typeof window.desk.onSourcesChanged !== 'function') return undefined
    return window.desk.onSourcesChanged(() => void refresh())
  }, [refresh])

  const readNow = async (id: SourceId): Promise<void> => {
    if (busy !== null || typeof window.desk.readSourceNow !== 'function') return
    setBusy(id)
    try {
      const result = await window.desk.readSourceNow({ source: id })
      if (result.ok) setRows(result.data.sources)
    } catch {
      // Keep the last rows; the unchanged state is still honestly shown.
    } finally {
      setBusy(null)
    }
  }

  if (rows.length === 0) return null

  return (
    <section aria-label="Source freshness" data-source-freshness className="mt-5">
      <h2 className="mb-2 text-base font-semibold">Sources</h2>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {rows.map((entry) => (
          <li
            key={entry.id}
            data-source-row={entry.id}
            data-source-state={entry.state}
            className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-field)] border border-[var(--rule)] px-3 py-2"
          >
            <p className="m-0">
              <span className="font-medium">{SOURCE_NAMES[entry.id]}</span>
              {': '}
              <span>{STATE_WORDS[entry.state]}</span>
              {entry.fileName !== null ? <span> ({entry.fileName})</span> : null}
              {entry.lastReadAt !== null ? (
                <span> · Last read {formatTime(entry.lastReadAt)}</span>
              ) : entry.state === 'paused' ? null : (
                <span> · Never read</span>
              )}
              {entry.sourceAt !== null && entry.sourceAt !== entry.lastReadAt ? (
                <span> · Source time {formatTime(entry.sourceAt)}</span>
              ) : null}
              {entry.note ? <span> · {entry.note}</span> : null}
            </p>
            <button
              type="button"
              className={`${BUTTON} px-2.5 py-1 text-xs`}
              disabled={busy !== null || entry.state === 'paused'}
              onClick={() => void readNow(entry.id)}
            >
              {busy === entry.id ? 'Reading…' : 'Read now'}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
