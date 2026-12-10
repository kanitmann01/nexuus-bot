import { type JSX, useEffect, useId, useRef, useState } from 'react'
import { BUTTON } from './control-styles'
import FaceSlot from './face/FaceSlot'
import { ConnectionStep } from './onboarding-connection-step'
import { DataStep } from './onboarding-data-step'
import { ExtrasStep } from './onboarding-extras-step'

export interface OnboardingModalProps {
  /** The completion marker is stored; the gate can hand over to the desk. */
  readonly onComplete: () => void
}

type Step = 'data' | 'connection' | 'extras'

/**
 * First-run setup as one modal over the desk: data first, then the optional AI
 * connection, then mail and calendar. Skip and Open my desk both write the same
 * completion marker, so the modal never returns on a later launch. There is no
 * account, no tour and no progress percentage.
 */
export function OnboardingModal({ onComplete }: OnboardingModalProps): JSX.Element {
  const [step, setStep] = useState<Step>('data')
  const [notice, setNotice] = useState<string | null>(null)
  const [connectionSkipped, setConnectionSkipped] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dialog = useRef<HTMLElement>(null)
  const titleId = useId()

  useEffect(() => {
    dialog.current?.focus()
  }, [])

  const finish = async (skipped: boolean): Promise<void> => {
    if (finishing) return
    setFinishing(true)
    setError(null)
    try {
      const result = await window.desk.completeArrival({ connectionSkipped: skipped })
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      onComplete()
    } catch {
      setError('The main process did not respond.')
    } finally {
      setFinishing(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-6">
      <section
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            void finish(true)
          }
        }}
        className="flex max-h-full w-full max-w-[560px] flex-col gap-5 overflow-y-auto rounded-[var(--r-modal)] border border-[var(--rule)] bg-[var(--surface)] px-8 py-6 focus:outline-none"
      >
        <header className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <FaceSlot slot="modal" />
            <h1 id={titleId} className="m-0 text-[22px] font-semibold tracking-[-0.01em]">
              Set up your desk
            </h1>
          </div>
          <button
            type="button"
            className={`${BUTTON} px-2.5 py-1.5 text-xs`}
            disabled={finishing}
            onClick={() => void finish(true)}
          >
            Skip for now
          </button>
        </header>

        <p className="m-0 text-sm leading-relaxed text-[var(--text-2)]">
          Nexuus reads a workbook you already have, tells you what changed, and answers questions
          about it. Everything stays on this PC.
        </p>

        {notice ? (
          <p role="status" className="m-0 text-xs leading-relaxed text-[var(--accent-text)]">
            {notice}
          </p>
        ) : null}

        {step === 'data' ? (
          <DataStep
            onContinue={(applied) => {
              if (applied) setNotice(applied)
              setStep('connection')
            }}
          />
        ) : null}

        {step === 'connection' ? (
          <ConnectionStep
            onBack={() => setStep('data')}
            onContinue={(skipped) => {
              setConnectionSkipped(skipped)
              setStep('extras')
            }}
          />
        ) : null}

        {step === 'extras' ? (
          <ExtrasStep
            connectionSkipped={connectionSkipped}
            finishing={finishing}
            onBack={() => setStep('connection')}
            onFinish={() => void finish(connectionSkipped)}
          />
        ) : null}

        {error ? (
          <p role="alert" className="m-0 text-sm text-[var(--bad)]">
            {error}
          </p>
        ) : null}

        <p className="m-0 border-t border-[var(--rule)] pt-4 text-xs leading-relaxed text-[var(--muted)]">
          No Nexuus account. No cloud sign-in. Your files are read, never changed.
        </p>
      </section>
    </div>
  )
}
