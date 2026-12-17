import { type JSX, useCallback, useEffect, useId, useRef, useState } from 'react'
import type { ActivityPreset } from '../../shared/activity-preset'
import type { ActivityEntry, ActivityKind, IpcError, LedgerDetail } from '../../shared/ipc-contract'
import { useFaceWait } from './face/useFaceWait'
import { ledgerTime, outcomeLabel, purposeLabel } from './ledger-time'

type LedgerEntry = ActivityEntry
const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'
const BUTTON =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] disabled:cursor-default disabled:opacity-50'
const PAGE_SIZE = 50
/** Mirrors MAX_TEXT_BYTES in the ledger writer; the renderer bundle cannot import main. */
const KEPT_TEXT = '256 KiB'
const LEGACY_TEXT = 'This call was recorded before the ledger kept text.'
const OUTCOME_STYLE: Readonly<Record<string, string>> = {
  complete: 'border-[var(--accent)] bg-[var(--accent-tint)] text-[var(--accent-text)]',
  ok: 'border-[var(--accent)] bg-[var(--accent-tint)] text-[var(--accent-text)]',
  saved: 'border-[var(--accent)] bg-[var(--accent-tint)] text-[var(--accent-text)]',
  error: 'border-[var(--bad)] text-[var(--bad)]',
  failed: 'border-[var(--bad)] text-[var(--bad)]',
  refused: 'border-[var(--bad)] text-[var(--bad)]',
  in_progress: 'border-[var(--live)] text-[var(--live)]',
}
const OUTCOME_FALLBACK = 'border-[var(--rule-strong)] text-[var(--muted)]'
const KINDS: readonly ActivityKind[] = [
  'Decision',
  'Memory',
  'Model call',
  'File',
  'Mail',
  'Settings',
  'Agent',
]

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

/** One plain sentence about the trail loaded so far, in the agent's voice. */
const agentSummary = (entries: LedgerEntry[]): string => {
  const parts = KINDS.map((kind) => ({
    kind,
    count: entries.filter((entry) => entry.kind === kind).length,
  })).filter((part) => part.count > 0)
  const listing = parts.map((part) => `${part.count} ${part.kind.toLowerCase()}`).join(', ')
  return `Here is the activity I have recorded for you: ${listing}.`
}

/** Writes text to the clipboard; rejects when neither path could copy it. */
const writeClipboard = async (text: string): Promise<void> => {
  if (navigator.clipboard) return navigator.clipboard.writeText(text)
  // Older Electron surfaces have no async clipboard on a file: page.
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  document.body.append(area)
  try {
    area.select()
    if (!document.execCommand('copy')) throw new Error('The copy command was refused.')
  } finally {
    area.remove()
  }
}

/**
 * One stored text with its copy action. `text` null means the call kept none:
 * a row from before the ledger kept text, or a call that produced no answer.
 */
const TextBlock = ({
  label,
  copyLabel,
  text,
  truncated,
  empty,
  attribute,
  copyOutcome,
  onCopy,
}: {
  readonly label: string
  readonly copyLabel: string
  readonly text: string | null
  readonly truncated: boolean
  readonly empty: string
  readonly attribute: string
  readonly copyOutcome: 'idle' | 'copied' | 'failed'
  readonly onCopy: (copyLabel: string, text: string) => void
}): JSX.Element => (
  <section className="flex flex-col gap-2" aria-label={label}>
    <div className="flex items-center justify-between gap-3">
      <h3 className="m-0 text-xs font-semibold">{label}</h3>
      {text === null ? null : (
        <button
          type="button"
          className={`${BUTTON} px-2 py-1 text-xs`}
          aria-label={copyLabel}
          onClick={() => onCopy(copyLabel, text)}
        >
          {copyOutcome === 'copied' ? 'Copied' : copyOutcome === 'failed' ? 'Copy failed' : 'Copy'}
        </button>
      )}
    </div>
    {text === null ? (
      <p className="m-0 text-xs text-[var(--muted)]">{empty}</p>
    ) : (
      <pre
        {...{ [attribute]: '' }}
        className="m-0 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface)] p-2 text-xs"
      >
        {text}
      </pre>
    )}
    {copyOutcome === 'failed' ? (
      <p role="alert" className="m-0 text-xs text-[var(--bad)]">
        I could not copy it to the clipboard; select the text and copy it yourself.
      </p>
    ) : null}
    {text !== null && truncated ? (
      <p className="m-0 text-xs text-[var(--muted)]">
        I keep the first {KEPT_TEXT}; the full size is shown above.
      </p>
    ) : null}
  </section>
)

/**
 * The one activity trail: decisions, memory changes, model calls, file and
 * mail reads, settings changes and agent passes, newest first. Model call
 * rows open the existing ledger detail inline (stored text, copy, focus);
 * every other row shows its plain target, status and time. Routine rows
 * (automatic file reads and mail polls) are hidden until asked for, with an
 * honest hidden count. Pages are bounded server-side; search and the kind
 * chips filter on the server, never over text the trail does not carry.
 */
export function ActivityView({
  initialPreset,
  onBackToAgents,
}: {
  initialPreset?: ActivityPreset | undefined
  onBackToAgents?: (() => void) | undefined
} = {}): JSX.Element {
  const [preset, setPreset] = useState(initialPreset)
  const searchField = useRef<HTMLInputElement>(null)
  const [entries, setEntries] = useState<LedgerEntry[] | null>(null)
  const [error, setError] = useState<IpcError | null>(null)
  const [total, setTotal] = useState(0)
  const [routineHidden, setRoutineHidden] = useState(0)
  const [counts, setCounts] = useState<Readonly<Record<string, number>>>({})
  const [kindFilter, setKindFilter] = useState<ActivityKind | null>(null)
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [showRoutine, setShowRoutine] = useState(false)
  const [nextOffset, setNextOffset] = useState(0)
  const [busy, setBusy] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<LedgerDetail | null>(null)
  const [detailError, setDetailError] = useState<IpcError | null>(null)
  const [clearArmed, setClearArmed] = useState(false)
  const [exportMessage, setExportMessage] = useState<string | null>(null)
  const [copyStatus, setCopyStatus] = useState<{ label: string; ok: boolean } | null>(null)
  const detailRef = useRef<HTMLElement>(null)
  const now = Date.now()
  useFaceWait(useId(), {
    active: busy,
    label: 'Reading the activity trail',
    quiet: error !== null,
    mood: 'working',
  })

  useEffect(() => {
    if (selectedId) detailRef.current?.focus()
  }, [selectedId])

  const read = useCallback(
    async (
      offset: number,
      append: boolean,
      pages = 1,
      filters?: { kind: ActivityKind | null; search: string; showRoutine: boolean },
    ): Promise<void> => {
      const active = filters ?? { kind: kindFilter, search, showRoutine }
      setBusy(true)
      setError(null)
      try {
        const collected: LedgerEntry[] = []
        let cursor = offset
        let seenTotal = 0
        for (let page = 0; page < pages; page += 1) {
          const result = await window.desk.listActivity({
            ...(preset ? { preset } : {}),
            offset: cursor,
            limit: PAGE_SIZE,
            ...(active.kind ? { kind: active.kind } : {}),
            ...(active.search ? { search: active.search } : {}),
            showRoutine: active.showRoutine,
          })
          if (!result.ok) {
            setError(result.error)
            return
          }
          collected.push(...result.data.rows)
          seenTotal = result.data.total
          setRoutineHidden(result.data.routineHidden)
          setCounts(
            Object.fromEntries(result.data.counts.map((entry) => [entry.kind, entry.count])),
          )
          cursor += result.data.rows.length
          if (result.data.rows.length < PAGE_SIZE) break
        }
        setTotal(seenTotal)
        setNextOffset(cursor)
        setEntries((previous) =>
          append && previous !== null ? dedupe([...previous, ...collected]) : dedupe(collected),
        )
      } catch {
        setError({ code: 'INTERNAL', message: 'The main process did not respond.' })
      } finally {
        setBusy(false)
      }
    },
    [kindFilter, search, showRoutine, preset],
  )

  useEffect(() => {
    void read(0, false)
  }, [read])

  const selected = entries?.find((row) => row.id === selectedId) ?? null
  const loadedPages = Math.max(1, Math.ceil((entries?.length ?? 0) / PAGE_SIZE))
  const legacy = detail !== null && detail.requestText === null && detail.responseText === null
  const hasMore = entries !== null && nextOffset < total
  const searchPending = searchInput.trim() !== search
  const canExport = entries !== null && !busy && !searchPending

  // Text is fetched only for the open model-call row, and again after a refresh.
  const detailRequest = useRef(0)
  const fetchDetail = useCallback(async (id: string): Promise<void> => {
    const ticket = ++detailRequest.current
    setDetail(null)
    setDetailError(null)
    setCopyStatus(null)
    try {
      const result = await window.desk.getLedgerDetail({ id })
      if (ticket !== detailRequest.current) return
      if (result.ok) setDetail(result.data)
      else setDetailError(result.error)
    } catch {
      if (ticket === detailRequest.current)
        setDetailError({ code: 'INTERNAL', message: 'The main process did not respond.' })
    }
  }, [])

  const selectedModelCallId = selected?.modelCallId
  useEffect(() => {
    if (selectedModelCallId) void fetchDetail(selectedModelCallId)
  }, [selectedModelCallId, fetchDetail])

  const copy = (label: string, text: string): void => {
    setCopyStatus(null)
    writeClipboard(text).then(
      () => setCopyStatus({ label, ok: true }),
      () => setCopyStatus({ label, ok: false }),
    )
  }
  const copyOutcome = (label: string): 'idle' | 'copied' | 'failed' =>
    copyStatus?.label === label ? (copyStatus.ok ? 'copied' : 'failed') : 'idle'

  const clear = async (): Promise<void> => {
    setClearArmed(false)
    setBusy(true)
    setError(null)
    try {
      const result = await window.desk.clearLedger()
      if (!result.ok) {
        setError(result.error)
        return
      }
      setSelectedId(null)
      setEntries([])
      setTotal(0)
      setNextOffset(0)
      await read(0, false)
    } catch {
      setError({ code: 'INTERNAL', message: 'The main process did not respond.' })
    } finally {
      setBusy(false)
    }
  }

  const clearResults = (): void => {
    setEntries(null)
    setCounts({})
    setTotal(0)
    setNextOffset(0)
    setRoutineHidden(0)
    setExportMessage(null)
    setSelectedId(null)
  }

  const applyFilters = (next: {
    kind: ActivityKind | null
    search: string
    showRoutine: boolean
  }): void => {
    if (busy) return
    if (next.kind === kindFilter && next.search === search && next.showRoutine === showRoutine)
      return
    // Never leave an old, potentially broader result visible/exportable
    // under new controls if the filtered read fails.
    clearResults()
    setKindFilter(next.kind)
    setSearch(next.search)
    setShowRoutine(next.showRoutine)
    // The read itself is owned by the effect over these filter states.
  }

  const exportCsv = async (): Promise<void> => {
    if (!canExport) return
    setExportMessage(null)
    setError(null)
    setBusy(true)
    try {
      const result = await window.desk.exportActivity({
        ...(preset ? { preset } : {}),
        ...(kindFilter ? { kind: kindFilter } : {}),
        ...(search ? { search } : {}),
        showRoutine,
      })
      if (!result.ok) {
        setError(result.error)
        return
      }
      setExportMessage(
        result.data.saved
          ? `Saved ${result.data.count} ${result.data.count === 1 ? 'row' : 'rows'} to the file you chose. The CSV holds the newest 10,000 rows across all sources, respecting the filters and routine setting above.`
          : 'No file was saved.',
      )
    } catch {
      setError({ code: 'INTERNAL', message: 'The main process did not respond.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {preset ? (
        <section aria-label="Activity filter" className="flex flex-wrap items-center gap-3">
          <h2 className="m-0 text-base font-semibold">Presentation PDF exports</h2>
          <button
            type="button"
            className={BUTTON}
            disabled={busy}
            onClick={() => {
              if (busy) return
              clearResults()
              setKindFilter(null)
              setSearchInput('')
              setSearch('')
              setShowRoutine(false)
              setPreset(undefined)
              searchField.current?.focus()
            }}
          >
            Clear PDF export filter
          </button>
          {onBackToAgents ? (
            <button type="button" className={BUTTON} disabled={busy} onClick={onBackToAgents}>
              Back to Agents
            </button>
          ) : null}
        </section>
      ) : null}
      {entries && entries.length > 0 ? (
        <p
          className="m-0 max-w-[620px] text-sm text-[var(--muted)]"
          aria-live="polite"
          data-agent-summary
        >
          {agentSummary(entries)}
        </p>
      ) : null}
      <form
        className="flex max-w-[620px] items-center gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          applyFilters({ kind: kindFilter, search: searchInput.trim(), showRoutine })
        }}
      >
        <label className="flex flex-1 items-center gap-2 text-sm text-[var(--muted)]">
          Search activity
          <input
            type="search"
            ref={searchField}
            value={searchInput}
            maxLength={200}
            data-activity-search
            className="min-w-0 flex-1 rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]"
            onChange={(event) => {
              setSearchInput(event.target.value)
              setExportMessage(null)
            }}
          />
        </label>
        <button type="submit" className={BUTTON} disabled={busy}>
          Search
        </button>
      </form>
      {searchPending ? (
        <p className="m-0 max-w-[620px] text-xs text-[var(--muted)]" role="status">
          Press Search to apply this text before exporting.
        </p>
      ) : null}
      <div className="flex max-w-[620px] flex-wrap items-center gap-2">
        <button
          type="button"
          className={BUTTON}
          aria-pressed={kindFilter === null}
          data-kind-chip="all"
          disabled={busy}
          onClick={() => applyFilters({ kind: null, search, showRoutine })}
        >
          All ({Object.values(counts).reduce((sum, count) => sum + count, 0)})
        </button>
        {KINDS.map((kind) => (
          <button
            key={kind}
            type="button"
            className={BUTTON}
            aria-pressed={kindFilter === kind}
            data-kind-chip={kind}
            disabled={busy}
            onClick={() => applyFilters({ kind, search, showRoutine })}
          >
            {kind} ({counts[kind] ?? 0})
          </button>
        ))}
      </div>
      <div className="flex max-w-[620px] flex-wrap items-center gap-3">
        <button
          type="button"
          className={BUTTON}
          aria-pressed={showRoutine}
          data-routine-toggle
          disabled={busy}
          onClick={() => applyFilters({ kind: kindFilter, search, showRoutine: !showRoutine })}
        >
          {showRoutine ? 'Hide routine work' : 'Show routine work'}
        </button>
        {!showRoutine && routineHidden > 0 ? (
          <span className="text-xs text-[var(--muted)]" data-routine-hidden>
            {routineHidden} routine {routineHidden === 1 ? 'row' : 'rows'} hidden
          </span>
        ) : null}
      </div>
      <div className="flex max-w-[620px] items-center justify-end gap-3">
        <button
          type="button"
          className={BUTTON}
          disabled={!canExport}
          onClick={() => void exportCsv()}
        >
          Export CSV
        </button>
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() => {
            void read(0, false, loadedPages).then(() => {
              if (selected?.modelCallId) void fetchDetail(selected.modelCallId)
            })
          }}
        >
          Refresh
        </button>
        <button
          type="button"
          className={BUTTON}
          disabled={busy || preset !== undefined}
          data-clear-armed={clearArmed ? 'true' : undefined}
          onClick={() => {
            if (!clearArmed) {
              setClearArmed(true)
              return
            }
            void clear()
          }}
          onBlur={() => setClearArmed(false)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setClearArmed(false)
          }}
        >
          {clearArmed ? 'Clear finished calls' : 'Clear history'}
        </button>
      </div>
      {clearArmed ? (
        <p className="m-0 max-w-[620px] text-xs text-[var(--muted)]" data-clear-confirm>
          This clears every finished model call. A call still running stays and can finish
          afterwards.
        </p>
      ) : null}
      {exportMessage ? (
        <p className="m-0 max-w-[620px] text-sm text-[var(--muted)]" data-export-message>
          {exportMessage}
        </p>
      ) : null}
      <p className="m-0 max-w-[620px] text-xs text-[var(--muted)]" data-export-note>
        Export saves the newest 10,000 rows across all sources, respecting the filters and routine
        setting above.
      </p>
      {error ? (
        <p
          role="alert"
          data-error-code={error.code}
          className="m-0 max-w-[620px] text-sm text-[var(--bad)]"
        >
          {error.message}
        </p>
      ) : null}
      {entries === null && !error ? <p role="status">Loading activity…</p> : null}
      {entries && entries.length === 0 ? (
        <section aria-label="Activity" className={CARD}>
          {!showRoutine && routineHidden > 0
            ? 'Only routine work matches. Choose Show routine work to see it.'
            : search || kindFilter
              ? 'No activity matches these filters.'
              : preset
                ? 'No PDF export activity yet.'
                : 'No activity has been recorded yet.'}
        </section>
      ) : null}
      {entries && entries.length > 0 ? (
        <ul
          aria-label="Activity trail"
          className="m-0 flex max-w-[620px] list-none flex-col gap-3 p-0"
        >
          {entries.map((row) => {
            const open = row.id === selectedId
            const isModelCall = row.kind === 'Model call'
            const heading = (
              <span className="flex min-w-0 flex-col gap-1">
                <span className="truncate text-sm font-medium" data-activity-target>
                  {row.target}
                </span>
                <span className="flex flex-wrap items-center gap-x-2 text-xs text-[var(--muted)]">
                  <span data-activity-kind>{row.kind}</span>
                  <span aria-hidden="true">·</span>
                  <span data-activity-action>{row.action}</span>
                  <span aria-hidden="true">·</span>
                  <time data-activity-time dateTime={timestamp(row.ts)} title={timestamp(row.ts)}>
                    {ledgerTime(row.ts, now)}
                  </time>
                  {row.detailCode ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span data-activity-detail>{row.detailCode}</span>
                    </>
                  ) : null}
                </span>
              </span>
            )
            const badge = (
              <span
                data-activity-status
                data-status={row.status}
                className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs ${OUTCOME_STYLE[row.status] ?? OUTCOME_FALLBACK}`}
              >
                {outcomeLabel(row.status)}
              </span>
            )
            if (!isModelCall) {
              return (
                <li key={row.id} data-activity-row>
                  <div className={`${CARD} flex items-center justify-between gap-3`}>
                    {heading}
                    {badge}
                  </div>
                </li>
              )
            }
            return (
              <li key={row.id} data-activity-row data-ledger-row>
                <button
                  id={`ledger-row-${row.id}`}
                  type="button"
                  aria-expanded={open}
                  aria-controls={open ? `ledger-detail-${row.id}` : undefined}
                  data-selected={open ? 'true' : undefined}
                  className={`${CARD} flex w-full cursor-pointer items-center justify-between gap-3 text-left ${open ? 'ring-2 ring-[var(--accent)]' : ''}`}
                  onClick={() => setSelectedId(open ? null : row.id)}
                >
                  {heading}
                  {badge}
                </button>
                {open && selected ? (
                  <section
                    id={`ledger-detail-${row.id}`}
                    ref={detailRef}
                    tabIndex={-1}
                    aria-label="Model call detail"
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
                      <dd className="m-0" title={row.modelCallId ?? row.id}>
                        {(row.modelCallId ?? row.id).length > 8
                          ? `${(row.modelCallId ?? row.id).slice(0, 8)}…`
                          : (row.modelCallId ?? row.id)}
                      </dd>
                      <dt className="text-[var(--muted)]">Endpoint</dt>
                      <dd className="m-0 break-all">{row.target}</dd>
                      <dt className="text-[var(--muted)]">Started</dt>
                      <dd className="m-0">
                        <time dateTime={timestamp(row.ts)} title={timestamp(row.ts)}>
                          {ledgerTime(row.ts, now)}
                        </time>
                      </dd>
                      <dt className="text-[var(--muted)]">Purpose</dt>
                      <dd className="m-0">
                        {row.modelOrPurpose ? purposeLabel(row.modelOrPurpose) : 'Not available'}
                      </dd>
                      <dt className="text-[var(--muted)]">Outcome</dt>
                      <dd className="m-0">{outcomeLabel(row.status)}</dd>
                      <dt className="text-[var(--muted)]">Duration</dt>
                      <dd className="m-0">{duration(row.durationMs)}</dd>
                      <dt className="text-[var(--muted)]">Request size</dt>
                      <dd className="m-0" data-ledger-request-bytes>
                        {size(row.requestBytes)}
                      </dd>
                      <dt className="text-[var(--muted)]">Response size</dt>
                      <dd className="m-0">{size(row.responseBytes)}</dd>
                    </dl>
                    {detailError ? (
                      <p
                        role="alert"
                        data-error-code={detailError.code}
                        className="m-0 text-xs text-[var(--bad)]"
                      >
                        {detailError.code === 'LEDGER_NOT_FOUND'
                          ? 'This call is no longer recorded; its detail is gone.'
                          : detailError.message}
                      </p>
                    ) : detail === null ? (
                      <p className="m-0 text-xs text-[var(--muted)]">Reading the stored text…</p>
                    ) : (
                      <>
                        <TextBlock
                          label="What I sent"
                          copyLabel="Copy what I sent"
                          attribute="data-ledger-request-text"
                          text={legacy ? null : detail.requestText}
                          truncated={detail.requestTruncated}
                          empty={legacy ? LEGACY_TEXT : 'No request text was kept for this call.'}
                          copyOutcome={copyOutcome('Copy what I sent')}
                          onCopy={copy}
                        />
                        <TextBlock
                          label="What came back"
                          copyLabel="Copy what came back"
                          attribute="data-ledger-response-text"
                          text={legacy ? null : detail.responseText}
                          truncated={detail.responseTruncated}
                          empty={
                            legacy
                              ? LEGACY_TEXT
                              : row.status === 'in_progress'
                                ? 'This call is still running; the answer appears after it finishes.'
                                : 'No answer text was kept for this call.'
                          }
                          copyOutcome={copyOutcome('Copy what came back')}
                          onCopy={copy}
                        />
                      </>
                    )}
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

/** Kept name for existing imports; the screen is the Activity trail. */
export const LedgerView = ActivityView
