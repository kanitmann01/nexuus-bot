import { type JSX, useEffect, useId, useState } from 'react'
import type { Brief } from '../../shared/brief'
import type { IpcError } from '../../shared/ipc-contract'
import { useFaceWait } from './face/useFaceWait'

type State =
  | { status: 'loading' }
  | { status: 'error'; error: IpcError }
  | { status: 'success'; data: Brief }

const formatMoney = (cents: string): string => {
  const negative = cents.startsWith('-')
  const digits = (negative ? cents.slice(1) : cents).replace(/^0+(?=\d)/, '').padStart(3, '0')
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}${whole}.${digits.slice(-2)}`
}

const workbookState = (workbook: Brief['workbook']): string => {
  if (workbook.status === 'missing') return 'first-look-missing'
  if (workbook.status !== 'ok') return workbook.status
  const empty = workbook.counts.added + workbook.counts.changed + workbook.counts.removed === 0
  return `ok-${empty ? 'empty' : 'changes'}-${workbook.windowCovered ? 'covered' : 'uncovered'}`
}

function WorkbookSection({ workbook }: { workbook: Brief['workbook'] }): JSX.Element {
  if (workbook.status === 'missing') {
    return (
      <p>
        First look: add a workbook at {workbook.expectedPath} with header
        id,text,amount_cents,updated_at.
      </p>
    )
  }
  if (workbook.status === 'invalid') {
    return <p>The workbook could not be read. Use the header id,text,amount_cents,updated_at.</p>
  }
  if (workbook.status === 'no-baseline') return <p>First look: workbook snapshot recorded.</p>

  const timestamp = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(workbook.baselineCapturedAt)
  const { added, changed, removed } = workbook.counts
  const empty = added + changed + removed === 0
  return (
    <>
      {empty ? (
        <p>
          {workbook.windowCovered
            ? 'Nothing changed in the last 24 hours'
            : `Nothing changed since ${timestamp}`}
        </p>
      ) : (
        <p>
          {workbook.windowCovered
            ? 'In the last 24 hours'
            : `Since ${timestamp} (less than 24 hours)`}
          : {added} added, {changed} changed, {removed} removed
        </p>
      )}
      {workbook.highlights.length > 0 ? (
        <ul>
          {workbook.highlights.map((highlight) => (
            <li key={`${highlight.kind}:${highlight.id}`}>
              {highlight.text} — {formatMoney(highlight.amountCents)}
              {highlight.kind === 'changed' &&
              highlight.deltaCents !== null &&
              BigInt(highlight.deltaCents) !== 0n
                ? ` (${highlight.deltaCents.startsWith('-') ? '' : '+'}${formatMoney(highlight.deltaCents)})`
                : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  )
}

export function DeskView(): JSX.Element {
  const [state, setState] = useState<State>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useFaceWait(useId(), {
    active: state.status === 'loading',
    label: 'Reading your desk',
    quiet: state.status === 'error',
    mood: 'working',
  })

  // biome-ignore lint/correctness/useExhaustiveDependencies: retry starts a fresh request.
  useEffect(() => {
    let active = true
    const run = async (): Promise<void> => {
      try {
        const result = await window.desk.getBrief()
        if (active)
          setState(
            result.ok
              ? { status: 'success', data: result.data }
              : { status: 'error', error: result.error },
          )
      } catch {
        if (active)
          setState({
            status: 'error',
            error: { code: 'INTERNAL', message: 'The main process did not respond.' },
          })
      }
    }
    void run()
    return () => {
      active = false
    }
  }, [attempt])

  if (state.status === 'loading') {
    return (
      <section aria-label="Opening brief" data-brief-state="loading">
        <p role="status">Loading opening brief…</p>
      </section>
    )
  }
  if (state.status === 'error') {
    return (
      <section
        aria-label="Opening brief"
        data-brief-state="error"
        data-error-code={state.error.code}
      >
        <p role="alert">{state.error.message}</p>
        <button
          type="button"
          onClick={() => {
            setState({ status: 'loading' })
            setAttempt((value) => value + 1)
          }}
        >
          Retry
        </button>
      </section>
    )
  }
  return (
    <section
      aria-label="Opening brief"
      data-brief-state={workbookState(state.data.workbook)}
      className="max-w-[620px] text-sm leading-relaxed"
    >
      <h2 className="text-base font-semibold">Opening brief</h2>
      <WorkbookSection workbook={state.data.workbook} />
      <h2 className="text-base font-semibold">Inbox</h2>
      <p>{state.data.inbox.unreadCount} unread</p>
      <ul>
        {state.data.inbox.items.map((item) => (
          <li key={item.id}>
            {item.title} — {item.source}
          </li>
        ))}
      </ul>
    </section>
  )
}
