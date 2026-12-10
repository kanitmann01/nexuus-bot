import { type JSX, type ReactNode, useCallback, useState } from 'react'
import type { IpcResult } from '../../shared/ipc-contract'
import { BUTTON } from './control-styles'
import { OnboardingModal } from './onboarding-modal'
import { useIpcResult } from './use-ipc-result'

export interface FirstRunGateProps {
  readonly children: ReactNode
}

interface FirstRunState {
  readonly completed: boolean
}

/**
 * Decides between the desk alone and the desk under the setup modal. The one
 * durable marker is `arrival_completed`, written by completing or skipping the
 * modal; a stored AI key is no longer a shortcut past setup, because the data
 * choice comes first.
 */
export function FirstRunGate({ children }: FirstRunGateProps): JSX.Element {
  const [done, setDone] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [session, setSession] = useState(0)
  const [attempt, setAttempt] = useState(0)

  const getFirstRun = useCallback(async (): Promise<IpcResult<FirstRunState>> => {
    // `attempt` is read on purpose: a retry must change the callback identity
    // so useIpcResult runs the request again.
    void attempt
    const arrival = await window.desk.getArrivalState()
    if (!arrival.ok) return arrival
    return { ok: true, data: { completed: arrival.data.completed } }
  }, [attempt])
  const firstRun = useIpcResult(getFirstRun)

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
          <button type="button" className={BUTTON} onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </button>
        </div>
      </main>
    )
  }

  const showModal = !done && !dismissed && !firstRun.data.completed

  return (
    <>
      {/* The key remounts the desk after setup, so it reads the chosen data
          source instead of the one it painted behind the modal. */}
      <div key={session} className="contents" inert={showModal}>
        {children}
      </div>
      {showModal ? (
        <OnboardingModal
          onClose={() => setDismissed(true)}
          onComplete={() => {
            setDone(true)
            setSession((value) => value + 1)
          }}
        />
      ) : null}
    </>
  )
}
