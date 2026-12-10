import { type JSX, useCallback, useEffect, useId, useState } from 'react'
import type { z } from 'zod'
import type { IpcError, ledgerEntrySchema } from '../../shared/ipc-contract'
import { useFaceWait } from './face/useFaceWait'
import { ledgerTime, outcomeLabel } from './ledger-time'

type LedgerEntry = z.infer<typeof ledgerEntrySchema>
const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'
const BUTTON =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] disabled:cursor-default disabled:opacity-50'
const PAGE_SIZE = 50
const OUTCOME_STYLE: Readonly<Record<string, string>> = {
  complete: 'border-[var(--accent)] bg-[var(--accent-tint)] text-[var(--accent-text)]',
  error: 'border-[var(--bad)] text-[var(--bad)]',
  in_progress: 'border-[var(--live)] text-[var(--live)]',
}
const OUTCOME_FALLBACK = 'border-[var(--rule-strong)] text-[var(--muted)]'

const timestamp = (value: number): string | undefined => {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

/**
 * Lists recorded model calls newest first and shows the stored metadata for
 * one. Pages of 50 keep the bridge payload bounded while "Show more" reaches
 * every recorded call; the next request's offset counts the rows the server
 * returned, not the rows kept after de-duplication, so a repeated row cannot
 * stall the walk. Refresh reads the ledger again so a call that finished (or
 * was marked interrupted by a relaunch) shows its updated outcome.
 *
 * The ledger carries no prompt or response text, so the detail states that the
 * text is not stored rather than presenting an empty payload.
 */
export function LedgerView(): JSX.Element {
  const [entries, setEntries] = useState<LedgerEntry[] | null>(null)
  const [error, setError] = useState<IpcError | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [nextOffset, setNextOffset] = useState(0)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<LedgerEntry | null>(null)
  const now = Date.now()
  useFaceWait(useId(), {
    active: busy,
    label: 'Reading the ledger',
    quiet: error !== null,
    mood: 'working',
  })

  const read = useCallback(async (offset: number, append: boolean): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const result = await window.desk.listLedger({ offset, limit: PAGE_SIZE })
      if (!result.ok) {
        setError(result.error)
        return
      }
      setHasMore(result.data.length === PAGE_SIZE)
      setNextOffset(offset + result.data.length)
      setEntries((previous) => {
        if (!append || previous === null) return result.data
        const seen = new Set(previous.map((row) => row.id))
        return [...previous, ...result.data.filter((row) => !seen.has(row.id))]
      })
    } catch {
      setError({ code: 'INTERNAL', message: 'The main process did not respond.' })
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    void read(0, false)
  }, [read])

  return (
    <div className="flex flex-col gap-4">
      <div className="flex max-w-[620px] items-center justify-between gap-3">
        <p className="m-0 text-sm text-[var(--muted)]" aria-live="polite">
          {entries && entries.length > 0
            ? `${entries.length} ${entries.length === 1 ? 'call' : 'calls'} shown`
            : null}
        </p>
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() => void read(0, false)}
        >
          Refresh
        </button>
      </div>
      {error ? (
        <p
          role="alert"
          data-error-code={error.code}
          className="m-0 max-w-[620px] text-sm text-[var(--bad)]"
        >
          {error.message}
        </p>
      ) : null}
      {entries === null && !error ? <p role="status">Loading ledger…</p> : null}
      {entries && entries.length === 0 ? (
        <section aria-label="Ledger" className={CARD}>
          No model calls have been recorded.
        </section>
      ) : null}
      {entries && entries.length > 0 ? (
        <ul
          aria-label="Model calls"
          className="m-0 flex max-w-[620px] list-none flex-col gap-3 p-0"
        >
          {entries.map((row) => (
            <li key={row.id} data-ledger-row>
              <button
                type="button"
                className={`${CARD} flex w-full cursor-pointer items-center justify-between gap-3 text-left`}
                onClick={() => setSelected(row)}
              >
                <span className="flex min-w-0 flex-col gap-1">
                  <span
                    className="truncate text-sm font-medium"
                    data-ledger-endpoint
                    title={row.endpoint}
                  >
                    {row.endpoint}
                  </span>
                  <span className="flex flex-wrap items-center gap-x-2 text-xs text-[var(--muted)]">
                    <time
                      data-ledger-time
                      dateTime={timestamp(row.startedAt)}
                      title={timestamp(row.startedAt)}
                    >
                      {ledgerTime(row.startedAt, now)}
                    </time>
                    <span aria-hidden="true">·</span>
                    <span data-ledger-purpose>{row.purpose}</span>
                  </span>
                </span>
                <span
                  data-ledger-outcome
                  data-outcome={row.outcome}
                  className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs ${OUTCOME_STYLE[row.outcome] ?? OUTCOME_FALLBACK}`}
                >
                  {outcomeLabel(row.outcome)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {hasMore ? (
        <button
          type="button"
          className={`${BUTTON} max-w-[620px]`}
          disabled={busy}
          onClick={() => void read(nextOffset, true)}
        >
          Show more
        </button>
      ) : null}
      {selected ? (
        <section aria-label="Ledger detail" data-ledger-detail className={CARD}>
          <div className="flex items-start justify-between gap-3">
            <h2>Call details</h2>
            <button
              type="button"
              className={`${BUTTON} px-2 py-1 text-xs`}
              onClick={() => setSelected(null)}
            >
              Close
            </button>
          </div>
          <dl>
            <dt>Call ID</dt>
            <dd>{selected.id}</dd>
            <dt>Endpoint</dt>
            <dd>{selected.endpoint}</dd>
            <dt>Started at</dt>
            <dd>{timestamp(selected.startedAt) ?? 'Invalid time'}</dd>
            <dt>Purpose</dt>
            <dd>{selected.purpose}</dd>
            <dt>Outcome</dt>
            <dd>{outcomeLabel(selected.outcome)}</dd>
            <dt>Duration (ms)</dt>
            <dd>{selected.durationMs ?? 'Not available'}</dd>
            <dt>Request bytes</dt>
            <dd data-ledger-request-bytes>{selected.requestBytes ?? 'Not available'}</dd>
            <dt>Response bytes</dt>
            <dd>{selected.responseBytes ?? 'Not available'}</dd>
          </dl>
          <p>Request and response text are not stored by design.</p>
        </section>
      ) : null}
    </div>
  )
}
