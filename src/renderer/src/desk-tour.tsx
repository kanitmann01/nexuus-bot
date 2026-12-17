import {
  createContext,
  type JSX,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { BUTTON, BUTTON_SMALL } from './control-styles'
import { PRIMARY } from './onboarding-styles'

const STEPS = [
  {
    title: 'See what changed on Desk',
    body: 'Start with the opening brief. Review workbook changes and what needs attention before choosing what to open.',
    hint: 'If you want to practice, use Opening brief → Use the sample desk when that option is available. Examples are labeled and don’t connect your accounts.',
  },
  {
    title: 'Open the source',
    body: 'Follow a meeting or message from Desk to its source. In Calendar, Find in local calendar searches titles in the loaded calendar. In Inbox, open a message or suggestion to review it.',
    hint: 'Opening a source does not approve a suggestion or mark a message handled.',
  },
  {
    title: 'Build a briefing you can review',
    body: 'Open Agents → Presentation Builder. Choose local workbook records or calendar events, check the evidence and wording, then save your reviewed briefing as a PDF.',
    hint: 'Builder does not call AI, upload, or share the briefing.',
  },
] as const

const TourContext = createContext<(() => void) | null>(null)

export function DeskTourLauncher(): JSX.Element | null {
  const open = useContext(TourContext)
  return open ? (
    <button type="button" data-desk-tour-launcher className={BUTTON_SMALL} onClick={open}>
      Take the tour
    </button>
  ) : null
}

/** Owned by the unlocked arrival gate. Its automatic offer exists only on the
 * successful first-run transition; the persisted arrival marker prevents a
 * second offer on relaunch and leaves all previous profiles replay-only. */
export function DeskTourGate({
  offerOnMount,
  children,
}: {
  readonly offerOnMount: boolean
  readonly children: ReactNode
}): JSX.Element {
  const [open, setOpen] = useState(offerOnMount)
  const restoreFocus = useRef(false)
  useEffect(() => {
    if (!open && restoreFocus.current) {
      restoreFocus.current = false
      document.querySelector<HTMLButtonElement>('[data-desk-tour-launcher]')?.focus()
    }
  }, [open])
  return (
    <TourContext.Provider value={() => setOpen(true)}>
      {children}
      {open ? (
        <TourModal
          onClose={() => {
            restoreFocus.current = true
            setOpen(false)
          }}
        />
      ) : null}
    </TourContext.Provider>
  )
}

function TourModal({ onClose }: { readonly onClose: () => void }): JSX.Element {
  const [step, setStep] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const name = useId()
  const description = useId()
  const current = STEPS[step] ?? STEPS[0]
  const last = step === STEPS.length - 1

  useEffect(() => {
    const element = dialog.current
    if (!element) return
    if (typeof element.showModal === 'function') element.showModal()
    else element.setAttribute('open', '')
    return () => {
      if (typeof element.close === 'function' && element.open) element.close()
      else element.removeAttribute('open')
    }
  }, [])

  useEffect(() => {
    void step
    heading.current?.focus()
  }, [step])

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>): void => {
    // In particular, don't let the Desk's Cmd/Ctrl+K shortcut open Ask behind us.
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    }
    if (event.key !== 'Tab') return
    const controls =
      event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])')
    const first = controls.item(0)
    const end = controls.item(controls.length - 1)
    if (
      event.shiftKey &&
      (document.activeElement === first || document.activeElement === heading.current)
    ) {
      event.preventDefault()
      end?.focus()
    } else if (!event.shiftKey && document.activeElement === end) {
      event.preventDefault()
      first?.focus()
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-modal="true"
      aria-labelledby={name}
      aria-describedby={description}
      className="m-auto max-h-[calc(100vh-2rem)] w-[calc(100%_-_2rem)] max-w-[520px] overflow-y-auto rounded-[var(--r-panel)] border border-[var(--rule-strong)] bg-[var(--surface)] p-5 text-[var(--text)] backdrop:bg-[var(--scrim)] sm:p-7"
      onKeyDown={onKeyDown}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={name} className="m-0 text-lg font-semibold">
          Desk tour
        </h2>
        <button type="button" className={BUTTON_SMALL} onClick={onClose}>
          Skip tour
        </button>
      </header>
      <p className="mt-5 mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--accent-text)]">
        Step {step + 1} of {STEPS.length}
      </p>
      <h3 ref={heading} tabIndex={-1} className="m-0 text-xl font-semibold">
        {current.title}
      </h3>
      <p id={description} className="mb-3 text-sm leading-relaxed text-[var(--text-2)]">
        {current.body}
      </p>
      <p className="m-0 rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface-2)] p-3 text-sm leading-relaxed text-[var(--text-2)]">
        {current.hint}
      </p>
      <footer className="mt-6 flex flex-wrap justify-end gap-2">
        {step > 0 ? (
          <button type="button" className={BUTTON} onClick={() => setStep(step - 1)}>
            Back
          </button>
        ) : null}
        <button
          type="button"
          className={PRIMARY}
          onClick={() => (last ? onClose() : setStep(step + 1))}
        >
          {last ? 'Done' : 'Next'}
        </button>
      </footer>
    </dialog>
  )
}
