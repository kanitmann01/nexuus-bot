import { type JSX, useCallback, useState } from 'react'
import type { WorkSourceId, WorkSourceState } from '../../shared/work-view'
import { BUTTON } from './control-styles'
import { type MeetingTarget, meetingKeys, SOURCE_LINK } from './source-target'
import { useIpcResult } from './use-ipc-result'

const SOURCE_LABEL: Record<WorkSourceId, string> = {
  workbook: 'Workbook',
  calendar: 'Calendar',
  mail: 'Mail',
}

const formatAt = (at: number): string =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(at)

function SourceLine({ source }: { source: WorkSourceState }): JSX.Element {
  return (
    <li
      data-source={source.id}
      data-source-status={source.status}
      className="flex gap-3 text-xs leading-[1.5]"
    >
      <span className="w-[68px] shrink-0 font-medium text-[var(--text-2)]">
        {SOURCE_LABEL[source.id]}
      </span>
      <span
        className={source.status === 'unavailable' ? 'text-[var(--bad)]' : 'text-[var(--muted)]'}
      >
        {source.status === 'unavailable' ? <span className="sr-only">Unavailable: </span> : null}
        {source.note}
      </span>
    </li>
  )
}

/**
 * The combined agent view: workbook, calendar and mail pooled in one reading,
 * with each source's own state kept visible. It reads over `work-view:get`; the
 * renderer never sees a store or a file path.
 *
 * It is a desk note, not a dashboard: one lead sentence, a short margin of
 * source states, then the pooled entries in plain lines.
 */
export function WorkView({
  omitSources = [],
  onOpenCalendar,
}: {
  onOpenCalendar?: ((meeting: MeetingTarget) => void) | undefined
  omitSources?: readonly WorkSourceId[]
} = {}): JSX.Element {
  const [revision, setRevision] = useState(0)
  const getWorkView = useCallback(() => {
    // `revision` is read on purpose: retry must change the callback identity.
    void revision
    return window.desk.getWorkView()
  }, [revision])
  const view = useIpcResult(getWorkView, { label: 'Gathering your work' })
  const retry = (): void => setRevision((value) => value + 1)

  if (view.status === 'loading') {
    return (
      <p role="status" className="m-0 text-sm text-[var(--muted)]">
        Gathering your work…
      </p>
    )
  }

  if (view.status === 'error') {
    return (
      <section
        aria-label="Combined view"
        data-work-state="error"
        className="max-w-[620px] text-sm leading-relaxed"
      >
        <p role="alert" data-error-code={view.error.code} className="m-0 text-[var(--bad)]">
          The combined view could not be loaded. {view.error.message}
        </p>
        <button type="button" onClick={retry} className={`${BUTTON} mt-3`}>
          Try again
        </button>
      </section>
    )
  }

  const { note, sources, items } = view.data
  // The opening brief already owns some sources on the Desk; each entry is
  // rendered once, by exactly one view.
  const rowKey = meetingKeys()
  const visible = items.filter((item) => !omitSources.includes(item.source))
  // A partial view is retryable: an unavailable source may just be a file that
  // is temporarily gone, and the note alone would leave the reader stuck.
  const partial = sources.some((source) => source.status === 'unavailable')
  return (
    <section
      aria-label="Combined view"
      data-work-state="success"
      className="max-w-[620px] text-sm leading-relaxed"
    >
      <h2 className="mt-0 mb-2 text-base font-semibold">In one view</h2>
      <p className="m-0 text-sm leading-[1.6] text-[var(--text-2)]">{note}</p>

      <ul
        aria-label="Sources"
        aria-live="polite"
        className="mt-4 mb-0 flex list-none flex-col gap-1 p-0"
      >
        {sources.map((source) => (
          <SourceLine key={source.id} source={source} />
        ))}
      </ul>

      {partial ? (
        <button type="button" onClick={retry} className={`${BUTTON} mt-3`}>
          Try again
        </button>
      ) : null}

      {items.length === 0 ? (
        <p className="mt-5 mb-0 text-sm text-[var(--muted)]">
          Nothing is waiting. When your workbook changes, a calendar event comes up, or mail
          arrives, it lands here together.
        </p>
      ) : visible.length === 0 ? (
        <p className="mt-5 mb-0 text-sm text-[var(--muted)]">
          Nothing beyond your opening brief yet.
        </p>
      ) : (
        <ul aria-label="Pooled items" className="mt-5 mb-0 flex list-none flex-col gap-4 p-0">
          {visible.map((item) => (
            <li
              key={
                item.source === 'calendar' && item.at !== null
                  ? rowKey(item.key, item.at)
                  : item.key
              }
              data-source={item.source}
              className="flex flex-col gap-0.5"
            >
              <div className="flex items-baseline justify-between gap-3">
                {onOpenCalendar &&
                item.source === 'calendar' &&
                item.at !== null &&
                item.key.startsWith('calendar:') ? (
                  <button
                    type="button"
                    className={SOURCE_LINK}
                    aria-label={`View event: ${item.title}`}
                    onClick={() => {
                      if (item.at !== null)
                        onOpenCalendar({
                          uid: item.key.slice('calendar:'.length),
                          startsAt: item.at,
                        })
                    }}
                  >
                    {item.title}
                  </button>
                ) : (
                  <p className="m-0 text-sm font-medium text-[var(--text)]">{item.title}</p>
                )}
                {item.allDay ? (
                  <span className="shrink-0 text-xs text-[var(--muted)]">All day</span>
                ) : item.at === null ? null : (
                  <time
                    dateTime={new Date(item.at).toISOString()}
                    className="shrink-0 text-xs text-[var(--muted)]"
                  >
                    {formatAt(item.at)}
                  </time>
                )}
              </div>
              <p className="m-0 text-xs leading-[1.5] text-[var(--muted)]">
                <span className="text-[var(--text-2)]">
                  {SOURCE_LABEL[item.source]}
                  {item.detail ? ' · ' : null}
                </span>
                {item.detail ? <span>{item.detail}</span> : null}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
