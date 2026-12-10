import { type JSX, useCallback, useEffect, useId, useRef, useState } from 'react'
import type { z } from 'zod'
import type { IpcError, ledgerEntrySchema } from '../../shared/ipc-contract'
import { useFaceWait } from './face/useFaceWait'
import { ledgerTime, outcomeLabel, purposeLabel } from './ledger-time'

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

const dedupe = (rows: LedgerEntry[]): LedgerEntry[] => {
  const seen = new Set<string>()
  return rows.filter((row) => {
    if (seen.has(row.id)) return false
    seen.add(row.id)
    return true
  })
}

const size = (value: number | null): string => (value === null ? 'Not available' : `${value} bytes`)

const duration = (value: number | null): string =>
  value === null ? 'Not available' : `${value} ms`

/** One plain sentence about the calls loaded so far, in the agent's voice. */
const agentSummary = (entries: LedgerEntry[]): string => {
  const count = (outcome: string): number =>
    entries.filter((entry) => entry.outcome === outcome).length
  const completed = count('complete')
  const failed = count('error')
  const running = count('in_progress')
  // A cancelled, interrupted or unknown stored outcome is neither done nor running.
  const other = entries.length - completed - failed - running
  const parts = [`${completed} completed`, `${failed} failed`]
  if (running > 0) parts.push(`${running} still running`)
  if (other > 0) parts.push(`${other} ended another way`)
  return `I made the ${entries.length} model ${entries.length === 1 ? 'call' : 'calls'} shown here for you: ${parts.join(', ')}.`
}

/**
 * Lists recorded model calls newest first and shows the stored metadata for
 * one. Pages of 50 keep the bridge payload bounded while "Show more" reaches
 * every recorded call; the next request's offset counts the rows the server
 * returned, not the rows kept after de-duplication, so a repeated row cannot
 * stall the walk. Refresh re-reads as many pages as are already on screen, so
 * it updates the list instead of collapsing it, and the open row is picked by
 * id so a refreshed row keeps its detail (or closes when it is gone).
 *
 * The detail opens inline under its row, takes focus, and closes on Escape or
 * its Close button, so a row click is never a silent no-op far below the fold.
 * The ledger carries no prompt or response text, so the detail states that the
 * text is not stored rather than presenting an empty payload.
 */
export function LedgerView(): JSX.Element {
  const [entries, setEntries] = useState<LedgerEntry[] | null>(null)
  const [error, setError] = useState<IpcError | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [nextOffset, setNextOffset] = useState(0)
  const [busy, setBusy] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const detail = useRef<HTMLElement>(null)
  const now = Date.now()
  useFaceWait(useId(), {
    active: busy,
    label: 'Reading the ledger',
    quiet: error !== null,
    mood: 'working',
  })

  useEffect(() => {
    if (selectedId) detail.current?.focus()
  }, [selectedId])

  const read = useCallback(async (offset: number, append: boolean, pages = 1): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const collected: LedgerEntry[] = []
      let cursor = offset
      let more = false
      for (let page = 0; page < pages; page += 1) {
        const result = await window.desk.listLedger({ offset: cursor, limit: PAGE_SIZE })
        if (!result.ok) {
          setError(result.error)
          return
        }
        collected.push(...result.data)
        cursor += result.data.length
        more = result.data.length === PAGE_SIZE
        if (!more) break
      }
      setHasMore(more)
      setNextOffset(cursor)
      setEntries((previous) =>
        append && previous !== null ? dedupe([...previous, ...collected]) : dedupe(collected),
      )
    } catch {
      setError({ code: 'INTERNAL', message: 'The main process did not respond.' })
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    void read(0, false)
  }, [read])

  const selected = entries?.find((row) => row.id === selectedId) ?? null
  const loadedPages = Math.max(1, Math.ceil((entries?.length ?? 0) / PAGE_SIZE))

  return (
    <div className="flex flex-col gap-4">
      {entries && entries.length > 0 ? (
        <p
          className="m-0 max-w-[620px] text-sm text-[var(--muted)]"
          aria-live="polite"
          data-agent-summary
        >
          {agentSummary(entries)}
        </p>
      ) : null}
      <div className="flex max-w-[620px] items-center justify-end gap-3">
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() => void read(0, false, loadedPages)}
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
          {entries.map((row) => {
            const open = row.id === selectedId
            return (
              <li key={row.id} data-ledger-row>
                <button
                  id={`ledger-row-${row.id}`}
                  type="button"
                  aria-expanded={open}
                  aria-controls={open ? `ledger-detail-${row.id}` : undefined}
                  data-selected={open ? 'true' : undefined}
                  className={`${CARD} flex w-full cursor-pointer items-center justify-between gap-3 text-left ${open ? 'ring-2 ring-[var(--accent)]' : ''}`}
                  onClick={() => setSelectedId(open ? null : row.id)}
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
                      <span data-ledger-purpose>{purposeLabel(row.purpose)}</span>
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
                {open && selected ? (
                  <section
                    id={`ledger-detail-${row.id}`}
                    ref={detail}
                    tabIndex={-1}
                    aria-label="Ledger detail"
                    data-ledger-detail
                    className={`${CARD} mt-2 flex flex-col gap-3 outline-none`}
                    onKeyDown={(event) => {
                      if (event.key !== 'Escape') return
                      setSelectedId(null)
                      document.getElementById(`ledger-row-${row.id}`)?.focus()
                    }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <h2 className="m-0 text-sm font-semibold">Call details</h2>
                      <button
                        type="button"
                        className={`${BUTTON} px-2 py-1 text-xs`}
                        onClick={() => {
                          setSelectedId(null)
                          document.getElementById(`ledger-row-${row.id}`)?.focus()
                        }}
                      >
                        Close
                      </button>
                    </div>
                    <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
                      <dt className="text-[var(--muted)]">Call</dt>
                      <dd className="m-0" title={row.id}>
                        {row.id.length > 8 ? `${row.id.slice(0, 8)}…` : row.id}
                      </dd>
                      <dt className="text-[var(--muted)]">Endpoint</dt>
                      <dd className="m-0 break-all">{row.endpoint}</dd>
                      <dt className="text-[var(--muted)]">Started</dt>
                      <dd className="m-0">
                        <time dateTime={timestamp(row.startedAt)} title={timestamp(row.startedAt)}>
                          {ledgerTime(row.startedAt, now)}
                        </time>
                      </dd>
                      <dt className="text-[var(--muted)]">Purpose</dt>
                      <dd className="m-0">{purposeLabel(row.purpose)}</dd>
                      <dt className="text-[var(--muted)]">Outcome</dt>
                      <dd className="m-0">{outcomeLabel(row.outcome)}</dd>
                      <dt className="text-[var(--muted)]">Duration</dt>
                      <dd className="m-0">{duration(row.durationMs)}</dd>
                      <dt className="text-[var(--muted)]">Request size</dt>
                      <dd className="m-0" data-ledger-request-bytes>
                        {size(row.requestBytes)}
                      </dd>
                      <dt className="text-[var(--muted)]">Response size</dt>
                      <dd className="m-0">{size(row.responseBytes)}</dd>
                    </dl>
                    <p className="m-0 text-xs text-[var(--muted)]">
                      Request and response text are not stored by design.
                    </p>
                  </section>
                ) : null}
              </li>
            )
          })}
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
    </div>
  )
}
