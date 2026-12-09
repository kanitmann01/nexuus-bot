import { type JSX, useEffect, useId, useState } from 'react'
import type { Brief } from '../../shared/brief'
import type { IpcError } from '../../shared/ipc-contract'
import { useFaceWait } from './face/useFaceWait'
import { subscribeInboxChanged } from './inbox-refresh'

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

const formatTimestamp = (value: number): string =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' }).format(value)

const announcement = (state: State): string => {
  if (state.status === 'loading') return 'Loading opening brief…'
  if (state.status === 'error') return ''
  const workbook = state.data.workbook
  if (workbook.status === 'missing')
    return workbook.reason === 'file_missing'
      ? 'Workbook not found. Add it and try again.'
      : 'No data folder is available. Check it and try again.'
  if (workbook.status === 'invalid')
    return 'The workbook could not be read. Check it and try again.'
  if (workbook.status === 'no-baseline') return 'First look: workbook snapshot recorded.'
  const { added, changed, removed } = workbook.counts
  if (added + changed + removed !== 0) return 'Opening brief loaded with workbook changes.'
  return workbook.windowCovered
    ? 'Nothing changed in the last 24 hours.'
    : `Nothing changed since ${formatTimestamp(workbook.baselineCapturedAt)}.`
}

function WorkbookSection({ workbook }: { workbook: Brief['workbook'] }): JSX.Element {
  if (workbook.status === 'missing') {
    return workbook.reason === 'file_missing' ? (
      <p>
        First look: workbook not found. Add a workbook at {workbook.expectedPath} with header
        id,text,amount_cents,updated_at, then try again.
      </p>
    ) : (
      <p>
        First look: no data folder is available. Check your data folder, then try again. Expected
        location: {workbook.expectedPath}. Workbook header: id,text,amount_cents,updated_at.
      </p>
    )
  }
  if (workbook.status === 'invalid') {
    return (
      <p>
        The workbook could not be read. Check the file size and format, including the header
        id,text,amount_cents,updated_at, then try again.
      </p>
    )
  }
  if (workbook.status === 'no-baseline') return <p>First look: workbook snapshot recorded.</p>

  const timestamp = formatTimestamp(workbook.baselineCapturedAt)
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

function NarrativeSection({
  narrative,
  onOpenSettings,
}: {
  narrative: NonNullable<Brief['narrative']>
  onOpenSettings?: (() => void) | undefined
}): JSX.Element {
  const text = narrative.status === 'error' ? narrative.message : narrative.text
  return (
    <div data-narrative-state={narrative.status}>
      <p role={narrative.status === 'error' ? 'alert' : undefined}>
        {text}
        {narrative.status === 'error' && !narrative.retryable && onOpenSettings ? (
          <button type="button" onClick={onOpenSettings}>
            Open settings
          </button>
        ) : null}
      </p>
      <details>
        <summary>What I used (identifiers only; no prompt text)</summary>
        <ul>
          {narrative.manifest.map((entry) => (
            <li key={entry}>{entry}</li>
          ))}
        </ul>
      </details>
    </div>
  )
}

export function DeskView({ onOpenSettings }: { onOpenSettings?: () => void } = {}): JSX.Element {
  const [state, setState] = useState<State>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [inboxRevision, setInboxRevision] = useState(0)
  useEffect(() => subscribeInboxChanged(() => setInboxRevision((value) => value + 1)), [])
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
  }, [attempt, inboxRevision])

  const retry = (): void => {
    setState({ status: 'loading' })
    setAttempt((value) => value + 1)
  }
  const canRetry =
    state.status === 'error' ||
    (state.status === 'success' &&
      (state.data.workbook.status === 'missing' ||
        state.data.workbook.status === 'invalid' ||
        (state.data.narrative?.status === 'error' && state.data.narrative.retryable)))

  return (
    <section
      aria-label="Opening brief"
      data-brief-state={
        state.status === 'success' ? workbookState(state.data.workbook) : state.status
      }
      data-error-code={state.status === 'error' ? state.error.code : undefined}
      className="max-w-[620px] text-sm leading-relaxed"
    >
      <p
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={state.status === 'loading' ? undefined : 'sr-only'}
      >
        {announcement(state)}
      </p>
      {state.status === 'error' && (
        <p role="alert">The opening brief could not be loaded. Please try again.</p>
      )}
      {state.status === 'success' && (
        <>
          <h2 className="text-base font-semibold">Opening brief</h2>
          {state.data.narrative ? (
            <NarrativeSection narrative={state.data.narrative} onOpenSettings={onOpenSettings} />
          ) : null}
          <WorkbookSection workbook={state.data.workbook} />
        </>
      )}
      {canRetry && (
        <button type="button" onClick={retry}>
          Retry
        </button>
      )}
      {state.status === 'success' && (
        <>
          <h2 className="text-base font-semibold">Inbox</h2>
          <p>{state.data.inbox.unreadCount} unread</p>
          <ul>
            {state.data.inbox.items.map((item) => (
              <li key={item.id}>
                {item.title} — {item.source}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
