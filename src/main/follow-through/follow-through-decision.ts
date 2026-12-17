import { createHash, createHmac, randomUUID } from 'node:crypto'
import type {
  FollowThroughDecision,
  FollowThroughLearningSummary,
  ReviewChoice,
  ReviewEvidence,
  ReviewLink,
} from '../../shared/follow-through'
import type { CalendarReviewSnapshot, ReviewOccurrence } from './follow-through-calendar'
import type {
  FollowThroughObservation,
  FollowThroughState,
  StoredFollowThroughItem,
} from './follow-through-store'

const HOUR = 3_600_000
const SIGNAL_LIFETIME = 30 * 24 * HOUR
const digest = (values: readonly unknown[]): string =>
  createHash('sha256').update(JSON.stringify(values)).digest('hex')

export const sameLink = (a: ReviewLink, b: ReviewLink): boolean =>
  a.sourceId === b.sourceId &&
  a.uid === b.uid &&
  a.startsAt === b.startsAt &&
  a.fingerprint === b.fingerprint

export const choiceFor = ({
  link,
  title,
  sourceLabel,
  sample,
}: ReviewOccurrence): ReviewChoice => ({
  id: digest([link.sourceId, link.uid, link.startsAt, link.fingerprint]),
  title,
  sourceLabel,
  startsAt: link.startsAt,
  sample,
})

/** Neither the occurrence nor its display name is inferred from item/project prose. */
export const reviewFor = (
  link: ReviewLink | null,
  calendar: CalendarReviewSnapshot,
  now: number,
): ReviewEvidence => {
  if (!link) return { status: 'unlinked' }
  if (link.startsAt <= now) return { status: 'past' }
  if (calendar.state === 'stale') return { status: 'stale' }
  if (calendar.state !== 'ready') return { status: 'missing' }
  const matches = calendar.occurrences.filter(
    ({ link: current }) =>
      current.sourceId === link.sourceId &&
      current.uid === link.uid &&
      current.startsAt === link.startsAt,
  )
  const match = matches.length === 1 ? matches[0] : undefined
  return match && sameLink(link, match.link)
    ? { status: 'current', occurrence: choiceFor(match) }
    : { status: 'changed' }
}

export const canWaitFor = (item: StoredFollowThroughItem, review: ReviewEvidence, now: number) =>
  item.closedAt === null &&
  review.status === 'current' &&
  review.occurrence.startsAt > now &&
  review.occurrence.startsAt < item.dueAt

export const liveObservations = (state: FollowThroughState, now: number) =>
  state.observations.filter(({ at }) => at <= now && now - at <= SIGNAL_LIFETIME)

export const learningFor = (
  state: FollowThroughState,
  projectId: string,
  now: number,
): FollowThroughLearningSummary => {
  if (!state.learningEnabled) return { status: 'off', items: 0, reviews: 0 }
  const scope = new Set(
    state.items
      .filter((item) => item.projectId === projectId && item.kind === 'external-confirmation')
      .map(({ id }) => id),
  )
  const observed = liveObservations(state, now).filter(({ itemId }) => scope.has(itemId))
  const positives = observed.filter(({ choice }) => choice === 'wait')
  // Moving/reconnecting one meeting does not create two independent observations.
  const distinctReviews = Math.min(
    new Set(positives.map(({ reviewIdentity }) => reviewIdentity)).size,
    new Set(positives.map(({ reviewTime }) => reviewTime)).size,
  )
  const status = observed.some(({ choice }) => choice === 'draft')
    ? 'mixed'
    : positives.length >= 2 && distinctReviews >= 2
      ? 'learned'
      : 'observing'
  return { status, items: positives.length, reviews: distinctReviews }
}

export const observedChoice = (
  itemId: string,
  occurrence: ReviewOccurrence,
  salt: string,
  choice: FollowThroughObservation['choice'],
  now: number,
): FollowThroughObservation => ({
  itemId,
  choice,
  at: now,
  reviewIdentity: createHmac('sha256', salt)
    .update(`identity:${occurrence.identity}`)
    .digest('hex'),
  reviewTime: createHmac('sha256', salt).update(`time:${occurrence.link.startsAt}`).digest('hex'),
})

export const decide = (
  item: StoredFollowThroughItem,
  learned: boolean,
  evidence: ReviewEvidence,
  now: number,
): FollowThroughDecision => {
  if (item.closedAt !== null) return { state: 'closed' }
  if (item.dueAt <= now) return { state: 'act', reason: 'due-now' }
  if (item.handling.kind === 'drafted') return { state: 'act', reason: 'owner-draft' }
  // Explain the visible deadline constraint even before any preference is learned.
  if (evidence.status === 'current' && item.dueAt <= evidence.occurrence.startsAt)
    return { state: 'act', reason: 'due-first' }
  const explicitWait = item.handling.kind === 'deferred'
  if (!learned && !explicitWait) return { state: 'act', reason: 'no-rule' }
  if (evidence.status !== 'current') return { state: 'review', reason: evidence.status }
  const until = evidence.occurrence.startsAt
  if (until <= now) return { state: 'review', reason: 'past' }
  return { state: 'wait', basis: explicitWait ? 'owner' : 'learned', until }
}

/** Fictional source snapshots are segregated from connected calendar data. */
export const sampleCalendar = (seededAt: number): CalendarReviewSnapshot => ({
  state: 'ready',
  occurrences: [
    { label: 'Aurora project review', hours: 4 },
    { label: 'Aurora follow-up review', hours: 10 },
    { label: 'Aurora readiness review', hours: 18 },
  ].map(({ label, hours }, index) => {
    const link = {
      sourceId: digest(['follow-through-sample-source-v2', seededAt]),
      uid: `fictional-review-${index + 1}`,
      startsAt: seededAt + hours * HOUR,
      fingerprint: digest(['follow-through-sample-occurrence-v2', seededAt, label, hours]),
    }
    return {
      link,
      identity: digest(['follow-through-sample-review-equality', index]),
      title: label,
      sourceLabel: 'Fictional calendar',
      sample: true,
    }
  }),
})

export const seedFollowThrough = (state: FollowThroughState, now: number): FollowThroughState => {
  const start = Math.floor(now / 60_000) * 60_000
  const aurora = { id: randomUUID(), name: 'Aurora rollout', review: null }
  const redwood = { id: randomUUID(), name: 'Redwood support', review: null }
  const item = (
    projectId: string,
    confirmation: string,
    hours: number,
  ): StoredFollowThroughItem => ({
    id: randomUUID(),
    projectId,
    confirmation,
    kind: 'external-confirmation',
    dueAt: start + hours * HOUR,
    closedAt: null,
    handling: { kind: 'open' },
  })
  return {
    ...state,
    seededAt: start,
    projects: [aurora, redwood],
    items: [
      item(aurora.id, 'Confirm who will own the rollout checklist', 24),
      item(aurora.id, 'Confirm coverage for launch day', 28),
      item(aurora.id, 'Confirm the rehearsal time', 2),
      item(aurora.id, 'Confirm who will send the rollout update', 30),
      item(redwood.id, 'Confirm the support handoff owner', 24),
    ],
  }
}
