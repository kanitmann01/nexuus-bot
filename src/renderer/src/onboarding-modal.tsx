import { type JSX, type KeyboardEvent, useEffect, useId, useRef, useState } from 'react'
import { BUTTON } from './control-styles'
import FaceSlot from './face/FaceSlot'
import { LocalProfileStep } from './local-profile'
import { ConnectionStep } from './onboarding-connection-step'
import { DataStep } from './onboarding-data-step'
import { recordOnboardingEvent } from './onboarding-events'
import { ExtrasStep } from './onboarding-extras-step'

export interface OnboardingModalProps {
  /** Escape was pressed: the gate may hand the desk back without a skip. */
  readonly onClose: () => void
  /** The completion marker is stored; the gate can hand over to the desk. */
  readonly onComplete: () => void
}

type Step = 'profile' | 'data' | 'connection' | 'extras'

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * First-run setup: local profile, data, optional AI, then mail and calendar.
 * Skip and Open my desk both write the same
 * completion marker, so the modal never returns on a later launch. Escape only
 * closes it for this session; it never records a skip. There is no cloud
 * account and no password sign-in here; the local profile gate runs before it.
 */
export function OnboardingModal({ onClose, onComplete }: OnboardingModalProps): JSX.Element | null {
  const [step, setStep] = useState<Step>('profile')
  const [notice, setNotice] = useState<string | null>(null)
  const [finishing, setFinishing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [closed, setClosed] = useState(false)
  const dialog = useRef<HTMLElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const titleId = useId()

  useEffect(() => {
    recordOnboardingEvent('arrival_viewed')
  }, [])

  useEffect(() => {
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog.current?.focus()
    return () => returnFocus.current?.focus()
  }, [])

  useEffect(() => {
    if (closed) returnFocus.current?.focus()
  }, [closed])

  // A step change hides the control that had focus, so put focus back inside
  // the new step and start it at the top instead of leaving it on the body.
  useEffect(() => {
    if (closed) return
    body.current?.scrollTo?.({ top: 0 })
    if (body.current) body.current.scrollTop = 0
    const panel = dialog.current?.querySelector<HTMLElement>(
      `[data-onboarding-step="${step}"]:not([hidden])`,
    )
    const next = panel?.querySelector<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select, textarea, a[href]',
    )
    const target = next ?? dialog.current
    target?.focus()
  }, [step, closed])

  const finish = async (outcome: 'completed' | 'skipped'): Promise<void> => {
    if (finishing) return
    setFinishing(true)
    setError(null)
    try {
      const result = await window.desk.completeArrival()
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      recordOnboardingEvent(outcome === 'skipped' ? 'arrival_skipped' : 'arrival_completed')
      onComplete()
    } catch {
      setError('The main process did not respond.')
    } finally {
      setFinishing(false)
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      setClosed(true)
      onClose()
      return
    }
    if (event.key !== 'Tab') return
    const focusable = [...(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter(
      // The other steps stay mounted so their state survives Back; they are not
      // part of the tab order while hidden.
      (element) => element.closest('[hidden]') === null,
    )
    if (focusable.length === 0) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (!first || !last) return
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  if (closed) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-6">
      <section
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-focus-ring="none"
        onKeyDown={handleKeyDown}
        className="flex max-h-[calc(100dvh-3rem)] w-full max-w-[560px] flex-col overflow-hidden rounded-[var(--r-modal)] border border-[var(--rule)] bg-[var(--surface)]"
      >
        <header className="flex flex-none items-start justify-between gap-4 px-8 pt-6">
          <div className="flex items-center gap-2.5">
            <FaceSlot slot="modal" />
            <h1 id={titleId} className="m-0 text-xl font-semibold tracking-tight">
              Set up your desk
            </h1>
          </div>
          <button
            type="button"
            className={`${BUTTON} px-2.5 py-1.5 text-xs`}
            disabled={finishing}
            onClick={() => void finish('skipped')}
          >
            Skip for now
          </button>
        </header>

        <div ref={body} className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-8 py-6">
          {notice ? (
            <p role="status" className="m-0 text-xs leading-relaxed text-[var(--accent-text)]">
              {notice}
            </p>
          ) : null}

          {/* Every step stays mounted: Back keeps the chosen folder, the sample choice
              and a typed key instead of silently resetting the form. */}
          <div data-onboarding-step="profile" hidden={step !== 'profile'}>
            <LocalProfileStep onContinue={() => setStep('data')} />
          </div>

          <div data-onboarding-step="data" hidden={step !== 'data'}>
            <DataStep
              onBack={() => setStep('profile')}
              onContinue={(applied) => {
                if (applied) setNotice(applied)
                setStep('connection')
              }}
            />
          </div>

          <div data-onboarding-step="connection" hidden={step !== 'connection'}>
            <ConnectionStep onBack={() => setStep('data')} onContinue={() => setStep('extras')} />
          </div>

          <div data-onboarding-step="extras" hidden={step !== 'extras'}>
            <ExtrasStep
              finishing={finishing}
              onBack={() => setStep('connection')}
              onFinish={() => void finish('completed')}
            />
          </div>

          {error ? (
            <p role="alert" className="m-0 text-sm text-[var(--bad)]">
              {error}
            </p>
          ) : null}
        </div>

        <p className="m-0 flex-none border-t border-[var(--rule)] px-8 py-4 text-xs leading-relaxed text-[var(--muted)]">
          No cloud account. Your local profile and files stay on this machine. Your selected source
          files stay in place. Optional providers have their own connection steps.
        </p>
      </section>
    </div>
  )
}
