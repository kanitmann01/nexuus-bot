import type { Commitment, Digest } from '../../shared/digest'
import type { WorkSourceId, WorkView } from '../../shared/work-view'

/**
 * Folds the commitments and the pooled work view into one digest. It does no
 * ranking of its own: the work view already ordered its entries by closeness to
 * now, and a commitment is listed because it is open, not because it scores.
 *
 * `omitSources` is a display partition, not a different read: the sources it
 * names are dropped from the changes and the source list because another card
 * on the same screen already renders them, so one entry never appears twice.
 */

/** How many of each list one digest shows; the rest stay in their stores. */
export const MAX_DIGEST_COMMITMENTS = 20
export const MAX_DIGEST_CHANGES = 20

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`

const counted = (commitments: number, changes: number): string => {
  if (commitments === 0 && changes === 0) return 'Nothing in your digest yet.'
  const parts = [
    commitments === 0 ? '' : plural(commitments, 'commitment'),
    changes === 0 ? '' : plural(changes, 'change'),
  ].filter((part) => part !== '')
  return `${parts.join(' and ')} in your digest.`
}

/** Says plainly when a list was cut, instead of quietly showing only 20. */
const leftOut = (hidden: number): string => {
  if (hidden === 0) return ''
  return hidden === 1
    ? ' 1 more entry is in its store.'
    : ` ${hidden} more entries are in their stores.`
}

export const composeDigest = ({
  commitments,
  view,
  now,
  omitSources = [],
}: {
  readonly commitments: readonly Commitment[]
  readonly view: WorkView
  readonly now: number
  readonly omitSources?: readonly WorkSourceId[]
}): Digest => {
  const omitted = new Set(omitSources)
  const open = commitments.filter((commitment) => commitment.status === 'active')
  const shownCommitments = open.slice(0, MAX_DIGEST_COMMITMENTS)
  const changes = view.items.filter((item) => !omitted.has(item.source))
  const shownChanges = changes.slice(0, MAX_DIGEST_CHANGES)
  const hidden = open.length - shownCommitments.length + (changes.length - shownChanges.length)
  return {
    generatedAt: now,
    note: `${counted(shownCommitments.length, shownChanges.length)}${leftOut(hidden)}`,
    commitments: shownCommitments,
    changes: shownChanges,
    sources: view.sources.filter((source) => !omitted.has(source.id)),
  }
}
