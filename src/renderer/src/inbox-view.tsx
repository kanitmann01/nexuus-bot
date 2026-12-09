import { type JSX, useCallback, useEffect, useState } from 'react'
import { subscribeInboxChanged } from './inbox-refresh'
import { useIpcResult } from './use-ipc-result'

const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'

const formatReceivedAt = (receivedAt: number): string =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(receivedAt)

/**
 * The first real store on screen: reads the local inbox over `inbox:list` and
 * renders the rows, an empty state, or the typed IPC error.
 */
export function InboxView(): JSX.Element {
  const [revision, setRevision] = useState(0)
  useEffect(() => subscribeInboxChanged(() => setRevision((value) => value + 1)), [])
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
      <p role="alert" data-error-code={inbox.error.code} className="m-0 text-sm text-[var(--bad)]">
        {inbox.error.message}
      </p>
    )
  }

  if (inbox.data.length === 0) {
    return (
      <section className={CARD} aria-label="Inbox">
        <h2 className="mt-0 mb-2 text-base font-semibold">Nothing waiting</h2>
        <p className="m-0 text-sm leading-[1.6] text-[var(--text-2)]">
          Messages and requests from your agent will appear here. The inbox is empty.
        </p>
      </section>
    )
  }

  return (
    <ul aria-label="Inbox items" className="m-0 flex max-w-[620px] list-none flex-col gap-3 p-0">
      {inbox.data.map((item) => (
        <li key={item.id}>
          <article className={`${CARD} flex flex-col gap-1.5`}>
            <div className="flex items-baseline justify-between gap-4">
              <h2 className="m-0 text-base font-semibold">{item.title}</h2>
              <time
                dateTime={new Date(item.receivedAt).toISOString()}
                className="shrink-0 text-xs text-[var(--faint)]"
              >
                {formatReceivedAt(item.receivedAt)}
              </time>
            </div>
            <p className="m-0 text-sm leading-[1.6] text-[var(--text-2)]">{item.body}</p>
            <p className="m-0 text-xs text-[var(--faint)]">
              {item.source}
              {item.read ? '' : ' · unread'}
            </p>
          </article>
        </li>
      ))}
    </ul>
  )
}
