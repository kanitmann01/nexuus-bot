import { type JSX, type ReactNode, useCallback, useState } from 'react'
import { AI_KEY_SECRET_NAME } from '../../shared/first-run'
import { ArrivalView } from './arrival-view'
import { BUTTON } from './control-styles'
import { useIpcResult } from './use-ipc-result'

export interface FirstRunGateProps {
  readonly children: ReactNode
}

/**
 * Decides between Arrival and the desk: with a stored AI key the app goes
 * straight in, without one it asks for the key and the data source. The check
 * runs in the renderer over `secret:has`, so the key itself never crosses the
 * bridge just to decide whether Arrival is needed.
 */
export function FirstRunGate({ children }: FirstRunGateProps): JSX.Element {
  const [arrived, setArrived] = useState(false)
  const [attempt, setAttempt] = useState(0)

  const getKey = useCallback(() => {
    // `attempt` is read on purpose: a retry must change the callback identity
    // so useIpcResult runs the request again.
    void attempt
    return window.desk.hasSecret(AI_KEY_SECRET_NAME)
  }, [attempt])
  const key = useIpcResult(getKey)

  if (arrived) {
    return <>{children}</>
  }

  if (key.status === 'loading') {
    return (
      <main className="flex min-h-full items-center justify-center px-6">
        <p role="status" className="m-0 text-sm text-[var(--muted)]">
          Opening your desk…
        </p>
      </main>
    )
  }

  if (key.status === 'error') {
    return (
      <main className="flex min-h-full items-center justify-center px-6">
        <div className="flex max-w-[420px] flex-col items-start gap-3">
          <p
            role="alert"
            data-error-code={key.error.code}
            className="m-0 text-sm text-[var(--bad)]"
          >
            {key.error.message}
          </p>
          <button type="button" className={BUTTON} onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </button>
        </div>
      </main>
    )
  }

  if (key.data.exists) {
    return <>{children}</>
  }

  return <ArrivalView onComplete={() => setArrived(true)} />
}
