import { type JSX, useEffect, useRef, useState } from 'react'
import { BUTTON } from './control-styles'
import type { FollowThroughDeskTarget } from './follow-through/follow-through-desk-entry'
import { FollowThroughEntry, FollowThroughViewScreen } from './follow-through/follow-through-view'
import { PresentationBuilder } from './presentation-view'

const PANEL =
  'min-w-0 rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface)] p-5 sm:p-6'
const CAPTION = 'text-sm leading-relaxed text-[var(--muted)]'
const PRIMARY =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--accent)] bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--canvas)] hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50'

export function AgentsView({
  initialFollowThrough,
  onBackToDesk,
  onOpenPdfActivity,
  onOpenCalendar,
  onOpenInbox,
}: {
  initialFollowThrough?: FollowThroughDeskTarget | undefined
  onBackToDesk?: (() => void) | undefined
  onOpenCalendar?: (() => void) | undefined
  onOpenInbox?: (() => void) | undefined
  onOpenPdfActivity?: (() => void) | undefined
} = {}): JSX.Element {
  const [open, setOpen] = useState<'presentation' | 'follow-through' | null>(
    initialFollowThrough ? 'follow-through' : null,
  )
  const returning = useRef<string | null>(null)
  useEffect(() => {
    if (!open && returning.current) {
      document.getElementById(returning.current)?.focus()
      returning.current = null
    }
  }, [open])
  const back = (returnTo: string) => {
    returning.current = returnTo
    setOpen(null)
  }
  if (open === 'presentation') return <PresentationBuilder onBack={() => back('open-builder')} />
  if (open === 'follow-through')
    return (
      <FollowThroughViewScreen
        onBack={onBackToDesk ?? (() => back('open-follow-through'))}
        backLabel={onBackToDesk ? 'Back to Desk' : 'Back to agents'}
        initialMode={initialFollowThrough?.mode ?? 'personal'}
        reviewOpenOnArrival={initialFollowThrough?.reviewOpen ?? false}
        openCalendar={onOpenCalendar}
      />
    )
  return (
    <div className="grid min-w-0 max-w-5xl gap-4">
      <FollowThroughEntry open={() => setOpen('follow-through')} />
      <section className={PANEL} aria-labelledby="presentation-roster-title">
        <p className="m-0 mb-3 text-xs font-semibold uppercase text-[var(--accent-text)]">
          Local specialist
        </p>
        <h2 id="presentation-roster-title" className="m-0 text-2xl font-semibold">
          Presentation Builder
        </h2>
        <p className={CAPTION}>
          Turn selected Workbook records and Calendar events into a short, source-linked briefing.
          Review the wording in Nexuus, then save a fixed PDF to a folder you choose.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            id="open-builder"
            className={PRIMARY}
            onClick={() => setOpen('presentation')}
          >
            Open Presentation Builder
          </button>
          {onOpenPdfActivity ? (
            <button type="button" className={`${BUTTON}`} onClick={onOpenPdfActivity}>
              View PDF export activity
            </button>
          ) : null}
        </div>
        <p className={`mb-0 ${CAPTION}`}>No AI calls, uploads or automatic sharing.</p>
      </section>
      {onOpenCalendar || onOpenInbox ? (
        <section
          aria-label="Review local work"
          className="grid min-w-0 gap-3 min-[880px]:grid-cols-2"
        >
          {onOpenCalendar ? (
            <div className={PANEL}>
              <h2 className="m-0 text-base font-semibold">Prepare for a meeting</h2>
              <p className={CAPTION}>See upcoming events or connect a calendar file.</p>
              <button type="button" className={BUTTON} onClick={onOpenCalendar}>
                Open Calendar
              </button>
            </div>
          ) : null}
          {onOpenInbox ? (
            <div className={PANEL}>
              <h2 className="m-0 text-base font-semibold">Review what needs a decision</h2>
              <p className={CAPTION}>
                Open the Inbox without accepting suggestions or marking messages handled.
              </p>
              <button type="button" className={BUTTON} onClick={onOpenInbox}>
                Open Inbox
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  )
}
