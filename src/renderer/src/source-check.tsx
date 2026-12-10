import { type JSX, useCallback, useEffect, useRef, useState } from 'react'
import { BUTTON } from './control-styles'
import { recordOnboardingEvent } from './onboarding-events'
import { useIpcResult } from './use-ipc-result'

/** Plain words for the workbook inspection; a path or header names never lead. */
const CHECK_COPY = {
  found: 'Workbook found.',
  missing: 'No workbook in this folder yet.',
  oversized: 'The workbook here is too large to read.',
  malformed: 'The workbook here can’t be read.',
  unreadable: 'The workbook here can’t be read right now.',
} as const

/**
 * The workbook inspection shown for a data source. It is information only: a
 * missing or broken workbook never disables the choice.
 */
export function SourceCheck({ path }: { readonly path: string | null }): JSX.Element {
  const [attempt, setAttempt] = useState(0)
  const region = useRef<HTMLDivElement>(null)
  const check = useCallback(() => {
    // `attempt` is read on purpose: a retry must change the callback identity.
    void attempt
    return window.desk.checkDataSource(path)
  }, [path, attempt])
  const result = useIpcResult(check)

  useEffect(() => {
    if (result.status !== 'success') return
    recordOnboardingEvent(
      'data_validation_result',
      result.data.status === 'invalid'
        ? { result: 'invalid', reason: result.data.reason }
        : { result: result.data.status },
    )
  }, [result])

  const retry = (): void => {
    // The button unmounts when the retry starts; keep focus on the row rather
    // than letting it fall to the document body while the check is in flight.
    region.current?.focus()
    setAttempt((value) => value + 1)
  }

  const copy =
    result.status !== 'success'
      ? null
      : result.data.status === 'found'
        ? CHECK_COPY.found
        : result.data.status === 'missing'
          ? CHECK_COPY.missing
          : result.data.reason === 'oversized'
            ? CHECK_COPY.oversized
            : result.data.reason === 'malformed'
              ? CHECK_COPY.malformed
              : CHECK_COPY.unreadable

  return (
    <div ref={region} tabIndex={-1} className="flex flex-col gap-2 focus:outline-none">
      {/* One live region for every state: screen readers announce text swapped
          inside it, not a newly mounted status node. */}
      <p role="status" className="m-0 text-xs text-[var(--muted)]">
        {result.status === 'loading' ? 'Checking the folder…' : (copy ?? '')}
      </p>

      {result.status === 'error' ? (
        <>
          <p
            role="alert"
            data-error-code={result.error.code}
            className="m-0 text-xs text-[var(--bad)]"
          >
            {result.error.message}
          </p>
          <button type="button" className={`${BUTTON} self-start`} onClick={retry}>
            Try again
          </button>
        </>
      ) : null}
    </div>
  )
}
