import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  type FollowThroughMode,
  followThroughInstant,
  followThroughItem,
  followThroughProject,
  reviewLink,
} from '../../shared/follow-through'
import type { DatabaseHandle } from '../database/database'
import { getSetting, setSetting } from '../database/settings-repository'

export const FOLLOW_THROUGH_CAP = { projects: 20, items: 100 }
const version = 2

// The obsolete manual-rule experiment is neither loaded nor backfilled.
const keyFor = (mode: FollowThroughMode) => `follow_through_v2_${mode}`
const workItem = followThroughItem.extend({
  handling: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('open') }),
    z.strictObject({ kind: z.literal('drafted') }),
    z.strictObject({ kind: z.literal('deferred'), review: reviewLink }),
  ]),
})
export type StoredFollowThroughItem = z.infer<typeof workItem>

const opaque = z.string().regex(/^[a-f0-9]{64}$/u)
const observation = z.strictObject({
  itemId: z.uuid(),
  reviewIdentity: opaque,
  reviewTime: opaque,
  choice: z.enum(['wait', 'draft']),
  at: followThroughInstant,
})
export type FollowThroughObservation = z.infer<typeof observation>

const stateSchema = z
  .strictObject({
    version: z.literal(version),
    revision: z.uuid().nullable(),
    seededAt: followThroughInstant.nullable(),
    projects: z.array(followThroughProject).max(FOLLOW_THROUGH_CAP.projects),
    items: z.array(workItem).max(FOLLOW_THROUGH_CAP.items),
    learningEnabled: z.boolean(),
    learningSalt: z.uuid(),
    observations: z.array(observation).max(FOLLOW_THROUGH_CAP.items),
  })
  .superRefine(({ projects, items, observations, learningEnabled }, ctx) => {
    const idSet = (records: readonly { id: string }[]) => new Set(records.map(({ id }) => id))
    const projectIds = idSet(projects)
    const itemIds = idSet(items)
    if (
      projectIds.size !== projects.length ||
      itemIds.size !== items.length ||
      items.some(({ projectId }) => !projectIds.has(projectId)) ||
      new Set(observations.map(({ itemId }) => itemId)).size !== observations.length ||
      observations.some(({ itemId }) => !itemIds.has(itemId)) ||
      (!learningEnabled && observations.length > 0)
    )
      ctx.addIssue({ code: 'custom', message: 'Invalid follow-through identities.' })
  })
export type FollowThroughState = z.infer<typeof stateSchema>

const empty = (): FollowThroughState => ({
  version,
  revision: null,
  seededAt: null,
  projects: [],
  items: [],
  learningEnabled: true,
  learningSalt: randomUUID(),
  observations: [],
})

/** One bounded private profile record per mode. Work and observations commit together. */
export const createFollowThroughStore = (database: DatabaseHandle) => {
  const read = (mode: FollowThroughMode): FollowThroughState => {
    const raw = getSetting(database, keyFor(mode))
    if (raw === null) return empty()
    if (raw.length > 256_000) throw Error('Follow-through state exceeds its bound.')
    const state = stateSchema.parse(JSON.parse(raw))
    if (state.revision === null || (mode === 'sample') !== (state.seededAt !== null))
      throw Error('Incorrect follow-through scope.')
    return state
  }
  return {
    read,
    write(mode: FollowThroughMode, before: FollowThroughState, next: FollowThroughState) {
      return database.sqlite
        .transaction((): FollowThroughState | null => {
          if (read(mode).revision !== before.revision) return null
          const valid = stateSchema.parse({ ...next, revision: randomUUID() })
          setSetting(database, keyFor(mode), JSON.stringify(valid))
          return valid
        })
        .immediate()
    },
  }
}
