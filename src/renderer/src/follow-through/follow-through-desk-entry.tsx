import { type JSX, useCallback, useEffect, useState } from 'react'
import type { FollowThroughEntryResult } from '../../../shared/follow-through'
import { CAPTION, PANEL, PRIMARY } from './follow-through-ui'

export type FollowThroughDeskTarget =
  | { mode: 'personal'; reviewOpen: boolean }
  | { mode: 'sample'; reviewOpen: false }

type DeskEntry = Extract<FollowThroughEntryResult, { ok: true }>['data']

/** One primary Desk action. Only a local count is read until the owner opens it. */
export function FollowThroughDeskEntry({
  open,
  returnFocus,
  onFocusReturned,
}: {
  open: (target: FollowThroughDeskTarget) => void
  returnFocus: boolean
  onFocusReturned: () => void
}): JSX.Element | null {
  const [entry, setEntry] = useState<DeskEntry>()
  useEffect(() => {
    let current = true
    void window.desk
      .getFollowThroughEntry?.()
      .then((result) => {
        if (current && result.ok) setEntry(result.data)
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [])
  const focus = useCallback(
    (button: HTMLButtonElement | null) => {
      if (button && returnFocus) {
        button.focus()
        onFocusReturned()
      }
    },
    [returnFocus, onFocusReturned],
  )
  if (!entry) return null
  const { hasPersonalProjects, openConfirmations, hasSample } = entry
  const resumeSample = !hasPersonalProjects && hasSample
  const label =
    openConfirmations > 0
      ? 'Review follow-ups'
      : resumeSample
        ? 'Continue the fictional follow-up'
        : 'Start a follow-up'
  return (
    <section
      aria-labelledby="desk-follow-through-title"
      className={`${PANEL} max-w-5xl border-[var(--rule-strong)] sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center`}
    >
      <div className="grid min-w-0 gap-1">
        <h2 id="desk-follow-through-title" className="m-0 text-base font-semibold">
          {openConfirmations > 0 ? 'Your follow-through' : 'Waiting on someone?'}
        </h2>
        <p className={CAPTION}>
          {openConfirmations > 0
            ? `${openConfirmations} open ${openConfirmations === 1 ? 'confirmation' : 'confirmations'}. See what to follow up on and what can wait.`
            : 'Choose whether to wait for a review or draft a nudge. Nothing is sent.'}
        </p>
      </div>
      <button
        ref={focus}
        type="button"
        className={`${PRIMARY} justify-self-start sm:justify-self-end`}
        onClick={() =>
          open(
            resumeSample
              ? { mode: 'sample', reviewOpen: false }
              : { mode: 'personal', reviewOpen: openConfirmations > 0 },
          )
        }
      >
        {label}
      </button>
    </section>
  )
}
