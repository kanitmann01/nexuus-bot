import { type JSX, type ReactNode, useCallback, useState } from 'react'
import { AI_KEY_SECRET_NAME } from '../../shared/first-run'
import type { IpcResult } from '../../shared/ipc-contract'
import { ArrivalView } from './arrival-view'
import { useIpcResult } from './use-ipc-result'

export interface FirstRunGateProps {
  readonly children: ReactNode
}

interface FirstRunState {
  readonly hasKey: boolean
  readonly completed: boolean
}

/**
 * Decides between Arrival and the desk: a stored AI key or a completed Arrival
 * both go straight in. The check runs in the renderer over `secret:has` and
 * `arrival:get`, so no secret value crosses the bridge just to decide.
 */
export function FirstRunGate({ children }: FirstRunGateProps): JSX.Element {
  const [arrived, setArrived] = useState(false)
  const [attempt, setAttempt] = useState(0)

  const getFirstRun = useCallback(async (): Promise<IpcResult<FirstRunState>> => {
    // `attempt` is read on purpose: a retry must change the callback identity
    // so useIpcResult runs the request again.
    void attempt
    const [key, arrival] = await Promise.all([
      window.desk.hasSecret(AI_KEY_SECRET_NAME),
      window.desk.getArrivalState(),
    ])
    if (!key.ok) return key
    if (!arrival.ok) return arrival
    return { ok: true, data: { hasKey: key.data.exists, completed: arrival.data.completed } }
  }, [attempt])
  const firstRun = useIpcResult(getFirstRun)

  if (arrived) {
    return <>{children}</>
  }

  if (firstRun.status === 'loading') {
    return (
      <main className="flex min-h-full items-center justify-center px-6">
        <p role="status" className="m-0 text-sm text-[var(--muted)]">
          Opening your desk…
        </p>
      </main>
    )
  }

  if (firstRun.status === 'error') {
    return (
      <main className="flex min-h-full items-center justify-center px-6">
        <div className="flex max-w-[420px] flex-col items-start gap-3">
          <p
            role="alert"
            data-error-code={firstRun.error.code}
            className="m-0 text-sm text-[var(--bad)]"
          >
            {firstRun.error.message}
          </p>
          <button
            type="button"
            className="cursor-pointer rounded-md border border-[var(--rule)] bg-transparent px-2.5 py-1 text-xs text-[var(--text-2)] hover:border-[var(--rule-strong)] hover:text-[var(--text)]"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Try again
          </button>
        </div>
      </main>
    )
  }

  if (firstRun.data.hasKey || firstRun.data.completed) {
    return <>{children}</>
  }

  return <ArrivalView onComplete={() => setArrived(true)} />
}
