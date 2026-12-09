import { type JSX, useCallback, useState } from 'react'
import type { WorkSourceId, WorkSourceState } from '../../shared/work-view'
import { useIpcResult } from './use-ipc-result'

const CARD =
  'max-w-[620px] rounded-[14px] border border-[#23252a] bg-[linear-gradient(180deg,#16181c,#121316)] px-6 py-[22px]'

const SOURCE_LABEL: Record<WorkSourceId, string> = {
  workbook: 'Workbook',
  calendar: 'Calendar',
  mail: 'Mail',
}

const SOURCE_MARK: Record<WorkSourceId, string> = {
  workbook: 'W',
  calendar: 'C',
  mail: 'M',
}

const formatAt = (at: number): string =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(at)

const sourceTone = (source: WorkSourceState): string =>
  source.status === 'unavailable' ? 'text-[#d8a48f]' : 'text-[#8f8c86]'

function SourceLine({ source }: { source: WorkSourceState }): JSX.Element {
  return (
    <li
      data-source={source.id}
      data-source-status={source.status}
      className={`flex items-baseline gap-2 text-xs ${sourceTone(source)}`}
    >
      <span
        aria-hidden="true"
        className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-[#2c2f35] text-[9px] text-[#a7a49d]"
      >
        {SOURCE_MARK[source.id]}
      </span>
      <span className="font-semibold text-[#a7a49d]">{SOURCE_LABEL[source.id]}</span>
      <span>{source.note}</span>
    </li>
  )
}

/**
 * The combined agent view: workbook, calendar and mail pooled in one reading,
 * with each source's own state kept visible. It reads over `work-view:get`; the
 * renderer never sees a store or a file path.
 */
export function WorkView(): JSX.Element {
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
      <p role="status" className="m-0 text-sm text-[#8f8c86]">
        Gathering your work…
      </p>
    )
  }

  if (view.status === 'error') {
    return (
      <section className={CARD} aria-label="Combined view" data-work-state="error">
        <p role="alert" data-error-code={view.error.code} className="m-0 text-sm text-[#d8a48f]">
          The combined view could not be loaded. {view.error.message}
        </p>
        <button type="button" onClick={retry} className="mt-3">
          Retry
        </button>
      </section>
    )
  }

  const { note, sources, items } = view.data
  return (
    <section className={CARD} aria-label="Combined view" data-work-state="success">
      <h2 className="mt-0 mb-2 text-base font-semibold">In one view</h2>
      <p className="m-0 text-sm leading-[1.6] text-[#a7a49d]">{note}</p>

      <ul aria-label="Sources" className="mt-3 mb-0 flex list-none flex-col gap-1.5 p-0">
        {sources.map((source) => (
          <SourceLine key={source.id} source={source} />
        ))}
      </ul>

      {items.length === 0 ? (
        <p className="mt-4 mb-0 text-sm text-[#8f8c86]">
          Nothing is waiting. When your workbook changes, a calendar event comes up, or mail
          arrives, it lands here together.
        </p>
      ) : (
        <ul aria-label="Pooled items" className="mt-4 mb-0 flex list-none flex-col gap-2.5 p-0">
          {items.map((item) => (
            <li
              key={item.key}
              data-source={item.source}
              className="border-t border-[#23252a] pt-2.5"
            >
              <div className="flex items-baseline justify-between gap-3">
                <p className="m-0 text-sm font-semibold text-[#e8e6e1]">{item.title}</p>
                {item.at === null ? null : (
                  <time
                    dateTime={new Date(item.at).toISOString()}
                    className="shrink-0 text-xs text-[#6c6a65]"
                  >
                    {formatAt(item.at)}
                  </time>
                )}
              </div>
              <p className="m-0 mt-0.5 text-xs leading-[1.5] text-[#8f8c86]">
                <span className="text-[#6c6a65]">{SOURCE_LABEL[item.source]} · </span>
                {item.detail}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
