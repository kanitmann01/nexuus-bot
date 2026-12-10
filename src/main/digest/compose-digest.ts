import type { Commitment, Digest } from '../../shared/digest'
import type { WorkView } from '../../shared/work-view'

/**
 * Folds the commitments and the pooled work view into one digest. It does no
 * ranking of its own: the work view already ordered its entries by closeness to
 * now, and a commitment is listed because it is open, not because it scores.
 *
 * `omitEntries` is a display partition, not a different read: the entries it
 * names are already rendered by another card on the same screen. Every entry
 * that card does not show - past its own caps - stays here, and every source
 * state stays visible.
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
    ? ' 1 more entry is not shown here.'
    : ` ${hidden} more entries are not shown here.`
}

export const composeDigest = ({
  commitments,
  view,
  now,
  omitEntries = [],
}: {
  readonly commitments: readonly Commitment[]
  readonly view: WorkView
  readonly now: number
  readonly omitEntries?: readonly string[]
}): Digest => {
  const omitted = new Set(omitEntries)
  const open = commitments.filter((commitment) => commitment.status === 'active')
  const shownCommitments = open.slice(0, MAX_DIGEST_COMMITMENTS)
  const changes = view.items.filter((item) => !omitted.has(item.key))
  const shownChanges = changes.slice(0, MAX_DIGEST_CHANGES)
  const hidden = open.length - shownCommitments.length + (changes.length - shownChanges.length)
  return {
    generatedAt: now,
    note: `${counted(shownCommitments.length, shownChanges.length)}${leftOut(hidden)}`,
    commitments: shownCommitments,
    changes: shownChanges,
    sources: view.sources,
  }
}
