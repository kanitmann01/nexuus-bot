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
    target?.focus({ preventScroll: true })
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
        className="flex max-h-[calc(100dvh-3rem)] w-full max-w-[1000px] flex-col overflow-hidden rounded-[var(--r-modal)] border border-[var(--rule)] bg-[var(--surface)]"
      >
        <header className="flex flex-none items-start justify-between gap-4 px-5 py-4 sm:px-8">
          <div className="flex items-center gap-2.5">
            <div className="min-[760px]:hidden">
              <FaceSlot slot="modal" />
            </div>
            <h1 id={titleId} className="m-0 text-xl font-semibold tracking-tight">
              Set up your desk
            </h1>
          </div>
          {step !== 'data' ? (
            <button
              type="button"
              className={`${BUTTON} px-2.5 py-1.5 text-xs`}
              disabled={finishing}
              onClick={() => void finish('skipped')}
            >
              Skip for now
            </button>
          ) : null}
        </header>

        <div className="flex min-h-0 flex-1 border-t border-[var(--rule)]">
          <aside className="hidden w-[29%] flex-none flex-col justify-center gap-5 border-r border-[var(--rule)] bg-[var(--surface-2)] px-6 py-8 min-[760px]:flex">
            <svg
              aria-hidden="true"
              viewBox="0 0 152 152"
              className="mx-auto w-full max-w-36 text-[var(--accent-text)]"
            >
              <circle
                cx="76"
                cy="76"
                r="73"
                fill="currentColor"
                fillOpacity=".08"
                stroke="currentColor"
                strokeOpacity=".32"
              />
              <circle
                cx="76"
                cy="76"
                r="52"
                fill="none"
                stroke="currentColor"
                strokeOpacity=".30"
              />
              <circle
                cx="76"
                cy="76"
                r="34"
                fill="none"
                stroke="currentColor"
                strokeOpacity=".30"
              />
              <circle cx="76" cy="76" r="20" fill="currentColor" />
              <g fill="currentColor">
                <circle cx="42" cy="61" r="4" />
                <circle cx="125" cy="55" r="4" />
                <circle cx="55" cy="124" r="3" />
              </g>
              <g fill="var(--surface)">
                <circle cx="71" cy="76" r="3" />
                <circle cx="81" cy="76" r="3" />
              </g>
            </svg>
            <p className="m-0 text-xl font-semibold leading-tight lg:text-2xl">
              Your work, <span className="text-[var(--accent-text)]">on this device.</span>
            </p>
            <p className="m-0 text-sm leading-relaxed text-[var(--text-2)]">
              Nexuus keeps your profile and drafts here. Connecting AI is optional.
            </p>
          </aside>
          <div
            ref={body}
            className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto bg-[var(--surface)] px-5 py-4 sm:px-8"
          >
            <ol
              aria-label="Setup progress"
              className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs text-[var(--muted)]"
            >
              {(
                [
                  ['profile', 'Local profile'],
                  ['data', 'Sources'],
                  ['connection', 'Optional AI'],
                  ['extras', 'Mail and calendar'],
                ] as const
              ).map(([key, label]) => (
                <li
                  key={key}
                  aria-current={step === key ? 'step' : undefined}
                  className={step === key ? 'font-semibold text-[var(--accent-text)]' : undefined}
                >
                  {label}
                </li>
              ))}
            </ol>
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
                onSkip={() => void finish('skipped')}
                finishing={finishing}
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
        </div>

        {step !== 'data' ? (
          <p className="m-0 flex-none border-t border-[var(--rule)] px-8 py-4 text-xs leading-relaxed text-[var(--muted)]">
            No cloud account. Your local profile and files stay on this machine. Your selected
            source files stay in place. Optional providers have their own connection steps.
          </p>
        ) : null}
      </section>
    </div>
  )
}
