import { type JSX, useCallback, useState } from 'react'
import type { z } from 'zod'
import type { ledgerEntrySchema } from '../../shared/ipc-contract'
import { useIpcResult } from './use-ipc-result'

type LedgerEntry = z.infer<typeof ledgerEntrySchema>
const CARD =
  'max-w-[620px] rounded-[14px] border border-[#23252a] bg-[linear-gradient(180deg,#16181c,#121316)] px-6 py-[22px]'

const timestamp = (value: number): string | undefined => {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

/**
 * Lists recent model calls newest first and shows the stored metadata for one.
 *
 * The ledger carries no prompt or response text, so the detail states that the
 * text is not stored rather than presenting an empty payload.
 */
export function LedgerView(): JSX.Element {
  const listLedger = useCallback(() => window.desk.listLedger(), [])
  const ledger = useIpcResult(listLedger)
  const [selected, setSelected] = useState<LedgerEntry | null>(null)

  if (ledger.status === 'loading') return <p role="status">Loading ledger…</p>
  if (ledger.status === 'error') return <p role="alert">{ledger.error.message}</p>
  if (ledger.data.length === 0) {
    return (
      <section aria-label="Ledger" className={CARD}>
        No model calls have been recorded.
      </section>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <ul aria-label="Model calls" className="m-0 flex max-w-[620px] list-none flex-col gap-3 p-0">
        {ledger.data.map((row) => (
          <li key={row.id} data-ledger-row>
            <button
              type="button"
              className={`${CARD} w-full cursor-pointer text-left`}
              onClick={() => setSelected(row)}
            >
              <span data-ledger-endpoint>{row.endpoint}</span>
              {' · '}
              <time data-ledger-time dateTime={timestamp(row.startedAt)}>
                {timestamp(row.startedAt) ?? 'Invalid time'}
              </time>
              {' · '}
              <span data-ledger-purpose>{row.purpose}</span>
              {' · '}
              {row.outcome}
            </button>
          </li>
        ))}
      </ul>
      {selected ? (
        <section aria-label="Ledger detail" data-ledger-detail className={CARD}>
          <h2>Call details</h2>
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
            <dd>{selected.outcome}</dd>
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
