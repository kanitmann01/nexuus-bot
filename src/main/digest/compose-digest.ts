import type { Commitment, Digest } from '../../shared/digest'
import type { WorkSourceId, WorkView } from '../../shared/work-view'

/**
 * Folds the commitments and the pooled work view into one digest. It does no
 * ranking of its own: the work view already ordered its entries by closeness to
 * now, and a commitment is listed because it is open, not because it scores.
 */

/** How many of each list one digest shows; the rest stay in their stores. */
export const MAX_DIGEST_COMMITMENTS = 20
export const MAX_DIGEST_CHANGES = 20

/** How a source is named inside a sentence. */
const SOURCE_WORD: Record<WorkSourceId, string> = {
  workbook: 'the workbook',
  calendar: 'the calendar',
  mail: 'mail',
}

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

/** One sentence about what the digest holds together, partial reads included. */
const digestNote = (commitments: number, changes: number, view: WorkView): string => {
  const missing = view.sources.filter((source) => source.status === 'unavailable')
  const lead = counted(commitments, changes)
  if (missing.length === 0) return lead
  const names = missing.map((source) => SOURCE_WORD[source.id]).join(' and ')
  const verb = missing.length === 1 ? 'is' : 'are'
  const clause = `${names} ${verb} not available, so this is partial.`
  return `${lead} ${clause.charAt(0).toUpperCase()}${clause.slice(1)}`
}

export const composeDigest = ({
  commitments,
  view,
  now,
}: {
  readonly commitments: readonly Commitment[]
  readonly view: WorkView
  readonly now: number
}): Digest => {
  const active = commitments
    .filter((commitment) => commitment.status === 'active')
    .slice(0, MAX_DIGEST_COMMITMENTS)
  const changes = view.items.slice(0, MAX_DIGEST_CHANGES)
  return {
    generatedAt: now,
    note: digestNote(active.length, changes.length, view),
    commitments: active,
    changes,
    sources: view.sources,
  }
}
