import type { JSX } from 'react'
import type {
  FollowThroughDecision,
  FollowThroughView,
  ReviewEvidence,
} from '../../../shared/follow-through'

export const PANEL =
  'grid min-w-0 gap-4 rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface)] p-4 sm:p-5'
export const CAPTION = 'm-0 text-sm leading-relaxed text-[var(--muted)]'
export const FIELD =
  'w-full min-w-0 rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)]'
export const PRIMARY =
  'rounded-[var(--r-field)] border border-[var(--accent)] bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50'
export const REVIEW_HEADING_ID = 'follow-through-review-picker'
const date = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
})
export const instant = (at: number): string => date.format(at)
const inputAt = (time: number): string => {
  const value = new Date(time)
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}T${pad(value.getHours())}:${pad(value.getMinutes())}`
}

/** Refuse nonexistent and ambiguous local times, rather than shifting the due instant. */
export const parseOwnerDue = (local: string): number | null => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(local)) return null
  const at = new Date(local).getTime()
  if (!Number.isFinite(at) || at < 0 || inputAt(at) !== local) return null
  for (let shift = -180; shift <= 180; shift += 15)
    if (shift !== 0 && inputAt(at + shift * 60_000) === local) return null
  return at
}

export const badges = {
  act: { label: 'Act', style: 'text-[var(--text)] bg-[var(--surface-3)]' },
  wait: { label: 'Wait', style: 'text-[var(--accent-text)] bg-[var(--surface-3)]' },
  review: { label: 'Needs review', style: 'text-[var(--text)] bg-[var(--surface-3)]' },
  closed: { label: 'Confirmed', style: 'text-[var(--muted)] bg-[var(--surface-2)]' },
}

export const DecisionBadge = ({
  state,
}: {
  state: FollowThroughDecision['state']
}): JSX.Element => (
  <span
    className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${badges[state].style}`}
  >
    {badges[state].label}
  </span>
)

const reasons: Record<Exclude<ReviewEvidence['status'], 'current'>, string> = {
  unlinked: 'No review is linked to this project.',
  missing: 'The linked calendar is unavailable or disconnected.',
  stale: 'The calendar export is too old or has no reliable timestamp.',
  changed: 'The linked occurrence changed, moved, disappeared, or no longer resolves uniquely.',
  past: 'The linked review has already started. Confirm the next step or link a new review.',
}

// Ready fictional calendars contain a fixed set of timed reviews.
export const fictionalReviewsEnded = (
  view: Pick<FollowThroughView, 'mode' | 'calendar' | 'choices'>,
): boolean => view.mode === 'sample' && view.calendar === 'ready' && view.choices.length === 0

export const evidenceSummary = (
  review: ReviewEvidence,
  fictionalReviewWindowEnded = false,
): string =>
  review.status === 'current'
    ? `${review.occurrence.title} · ${instant(review.occurrence.startsAt)} · ${review.occurrence.sourceLabel}`
    : review.status === 'past' && fictionalReviewWindowEnded
      ? 'The linked review has already started. Confirm the next step.'
      : reasons[review.status]
