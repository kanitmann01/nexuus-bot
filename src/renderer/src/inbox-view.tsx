import { type JSX, useCallback, useEffect, useState } from 'react'
import type { IpcError } from '../../shared/ipc-contract'
import { isMailThreadItemId } from '../../shared/mail'
import { InboxCardsSection } from './inbox-cards'
import { notifyInboxChanged, subscribeInboxChanged } from './inbox-refresh'
import type { InboxTarget } from './source-target'
import { useIpcResult } from './use-ipc-result'

const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'

const formatReceivedAt = (receivedAt: number): string =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(receivedAt)

const BRIDGE_FAILURE: IpcError = {
  code: 'INTERNAL',
  message: 'The main process did not respond.',
}

/**
 * The first real store on screen: reads the local inbox over `inbox:list` and
 * renders the rows, an empty state, or the typed IPC error.
 */
export function InboxView({
  focusTarget,
}: {
  focusTarget?: InboxTarget | undefined
} = {}): JSX.Element {
  const [revision, setRevision] = useState(0)
  // Do not consume a link until its row or an explanation actually mounts.
  // A superseded first read can finish late; later refreshes must not steal focus.
  const [arrivedAt, setArrivedAt] = useState<number>()
  const itemId = arrivedAt === undefined || arrivedAt === revision ? focusTarget?.id : undefined
  const focusOnArrival = useCallback(
    (node: HTMLElement | null) => {
      if (node) {
        node.focus()
        setArrivedAt(revision)
      }
    },
    [revision],
  )
  const [actionError, setActionError] = useState<IpcError | null>(null)
  const [handling, setHandling] = useState<string | null>(null)
  useEffect(() => subscribeInboxChanged(() => setRevision((value) => value + 1)), [])
  useEffect(() => {
    if (typeof window.desk.onMailChanged !== 'function') return
    return window.desk.onMailChanged(() => setRevision((value) => value + 1))
  }, [])
  const listInbox = useCallback(() => {
    // `revision` is read on purpose: a refresh must change the callback identity
    // so useIpcResult runs the request again.
    void revision
    return window.desk.listInbox()
  }, [revision])
  const inbox = useIpcResult(listInbox)

  if (inbox.status === 'loading') {
    return (
      <p role="status" className="m-0 text-sm text-[var(--muted)]">
        Loading your inbox…
      </p>
    )
  }

  if (inbox.status === 'error') {
    return (
      <p
        ref={itemId ? focusOnArrival : undefined}
        tabIndex={itemId ? -1 : undefined}
        role="alert"
        data-error-code={inbox.error.code}
        className="m-0 text-sm text-[var(--bad)]"
      >
        {inbox.error.message}
      </p>
    )
  }

  const missing =
    itemId && !inbox.data.some((item) => item.id === itemId) ? (
      <p role="status" tabIndex={-1} ref={focusOnArrival}>
        That message is no longer in your inbox.
      </p>
    ) : null
  if (inbox.data.length === 0) {
    return (
      <>
        <InboxCardsSection revision={revision} />
        {missing}
        <section className={CARD} aria-label="Inbox">
          <h2 className="mt-0 mb-2 text-base font-semibold">Nothing waiting</h2>
          <p className="m-0 text-sm leading-[1.6] text-[var(--text-2)]">
            Messages and requests for me will appear here. The inbox is empty.
          </p>
        </section>
      </>
    )
  }

  const unread = inbox.data.filter((item) => !item.read).length
  const handled = inbox.data.length - unread
  const hasSample = inbox.data.some((item) => item.source === 'Sample')

  return (
    <>
      <InboxCardsSection revision={revision} />
      {missing}
      <p className="m-0 mb-3 max-w-[620px] text-sm text-[var(--muted)]" data-agent-summary>
        {`I see ${inbox.data.length} ${
          inbox.data.length === 1 ? 'message' : 'messages'
        } in your inbox: ${unread} unread and ${handled} handled.`}
      </p>
      {actionError ? (
        <p
          role="alert"
          data-error-code={actionError.code}
          className="m-0 mb-3 text-sm text-[var(--bad)]"
        >
          {actionError.message}
        </p>
      ) : null}
      {hasSample ? (
        <p
          role="status"
          className="m-0 mb-3 max-w-[620px] rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-2)]"
        >
          You are looking at sample data.
        </p>
      ) : null}
      <ul aria-label="Inbox items" className="m-0 flex max-w-[620px] list-none flex-col gap-3 p-0">
        {inbox.data.map((item) => (
          <li key={item.id}>
            <article
              className={`${CARD} flex flex-col gap-1.5`}
              aria-label={item.id === itemId ? item.title : undefined}
              tabIndex={item.id === itemId ? -1 : undefined}
              ref={item.id === itemId ? focusOnArrival : undefined}
            >
              {item.id === itemId ? (
                <span className="text-xs text-[var(--muted)]">From Desk</span>
              ) : null}
              <div className="flex items-baseline justify-between gap-4">
                <h2 className="m-0 min-w-0 break-words text-base font-semibold">{item.title}</h2>
                {item.receivedAt > 0 ? (
                  <time
                    dateTime={new Date(item.receivedAt).toISOString()}
                    title={new Date(item.receivedAt).toLocaleString()}
                    className="shrink-0 text-xs text-[var(--muted)]"
                  >
                    {formatReceivedAt(item.receivedAt)}
                  </time>
                ) : (
                  <span
                    title="No date was recorded for this item"
                    className="shrink-0 text-xs text-[var(--muted)]"
                  >
                    undated
                  </span>
                )}
              </div>
              <p className="m-0 text-sm leading-[1.6] text-[var(--text-2)]">{item.body}</p>
              <div className="flex items-center justify-between gap-3 text-xs text-[var(--muted)]">
                <p className="m-0 flex items-center gap-2">
                  <span>
                    {[
                      isMailThreadItemId(item.id) ? 'mail' : item.source,
                      item.read ? null : 'unread',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {item.source === 'Sample' ? (
                    <span className="rounded-[var(--r-field)] border border-[var(--rule)] px-1.5 py-0.5 font-medium tracking-wide uppercase">
                      Sample
                    </span>
                  ) : null}
                </p>
                {isMailThreadItemId(item.id) ? (
                  <button
                    type="button"
                    disabled={handling === item.id}
                    className="shrink-0 cursor-pointer whitespace-nowrap rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--text)] transition-opacity motion-reduce:transition-none hover:opacity-80 disabled:cursor-default disabled:opacity-50"
                    onClick={() => {
                      setHandling(item.id)
                      void window.desk
                        .markMailHandled({ itemId: item.id })
                        .then((result) => {
                          if (!result.ok) {
                            setActionError(result.error)
                            return
                          }
                          setActionError(null)
                          notifyInboxChanged()
                        })
                        .catch(() => setActionError(BRIDGE_FAILURE))
                        .finally(() => setHandling(null))
                    }}
                  >
                    Mark handled
                  </button>
                ) : null}
              </div>
            </article>
          </li>
        ))}
      </ul>
    </>
  )
}
