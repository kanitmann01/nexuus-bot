import { z } from 'zod'
import type { IpcResult } from './ipc-contract'

export const followThroughMode = z.enum(['personal', 'sample'])
export type FollowThroughMode = z.infer<typeof followThroughMode>
export type FollowThroughEntryResult = IpcResult<{
  readonly hasPersonalProjects: boolean
  readonly openConfirmations: number
  readonly hasSample: boolean
}>

const id = z.uuid()
const digest = z.string().regex(/^[a-f0-9]{64}$/u)
// The UI presents local wall time, but decisions are only ever made on instants.
export const followThroughInstant = z.number().int().min(0).max(8_640_000_000_000_000)
const label = (max: number) =>
  z
    .string()
    .max(max)
    .trim()
    .min(1)
    .regex(/^[^\p{Cc}\u202a-\u202e\u2066-\u2069]+$/u)
export const projectName = label(64)
export const confirmationText = label(160)

const input = { mode: followThroughMode, revision: id.nullable() }
export const followThroughRequest = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('read'), mode: followThroughMode }),
  z.strictObject({
    kind: z.literal('start-sample'),
    mode: z.literal('sample'),
    revision: z.null(),
  }),
  z.strictObject({ ...input, kind: z.literal('add-project'), name: projectName }),
  z.strictObject({
    ...input,
    kind: z.literal('add-item'),
    projectId: id,
    confirmation: confirmationText,
    dueAt: followThroughInstant,
  }),
  z.strictObject({ ...input, kind: z.literal('close-item'), itemId: id }),
  z.strictObject({ ...input, kind: z.literal('link-review'), projectId: id, occurrence: digest }),
  z.strictObject({ ...input, kind: z.literal('wait-for-review'), itemId: id }),
  z.strictObject({ ...input, kind: z.literal('draft-now'), itemId: id }),
  z.strictObject({ ...input, kind: z.literal('undo-learning'), projectId: id }),
  z.strictObject({ ...input, kind: z.literal('set-learning'), enabled: z.boolean() }),
  z.strictObject({ ...input, kind: z.literal('forget-learning') }),
])
export type FollowThroughRequest = z.infer<typeof followThroughRequest>

export const reviewLink = z.strictObject({
  sourceId: digest,
  uid: z.string().min(1).max(512),
  startsAt: followThroughInstant,
  fingerprint: digest,
})
export type ReviewLink = z.infer<typeof reviewLink>

export interface ReviewChoice {
  readonly id: string
  readonly title: string
  readonly startsAt: number
  readonly sourceLabel: string
  readonly sample: boolean
}

export type ReviewEvidence =
  | { readonly status: 'current'; readonly occurrence: ReviewChoice }
  | { readonly status: 'unlinked' | 'missing' | 'stale' | 'changed' | 'past' }

export const followThroughItem = z.strictObject({
  id,
  projectId: id,
  kind: z.literal('external-confirmation'),
  confirmation: confirmationText,
  dueAt: followThroughInstant,
  closedAt: followThroughInstant.nullable(),
})
export type FollowThroughItem = z.infer<typeof followThroughItem>

export const followThroughProject = z.strictObject({
  id,
  name: projectName,
  review: reviewLink.nullable(),
})
export type FollowThroughProject = z.infer<typeof followThroughProject>

export type FollowThroughDecision =
  | { readonly state: 'act'; readonly reason: 'no-rule' | 'due-first' | 'due-now' | 'owner-draft' }
  | { readonly state: 'wait'; readonly basis: 'owner' | 'learned'; readonly until: number }
  | { readonly state: 'review'; readonly reason: Exclude<ReviewEvidence['status'], 'current'> }
  | { readonly state: 'closed' }

export interface FollowThroughLearningSummary {
  readonly status: 'off' | 'observing' | 'learned' | 'mixed'
  readonly items: number
  readonly reviews: number
}

export interface FollowThroughView {
  readonly mode: FollowThroughMode
  readonly revision: string | null
  readonly checkedAt: number
  readonly learningEnabled: boolean
  readonly calendar: 'ready' | 'missing' | 'unavailable' | 'stale'
  readonly choices: readonly ReviewChoice[]
  readonly projects: readonly {
    readonly id: string
    readonly name: string
    readonly review: ReviewEvidence
    readonly learning: FollowThroughLearningSummary
  }[]
  readonly items: readonly (FollowThroughItem & {
    readonly decision: FollowThroughDecision
    readonly handling: 'open' | 'deferred' | 'drafted' | 'closed'
    readonly canWait: boolean
    readonly review: ReviewEvidence
  })[]
}

export type FollowThroughResult = IpcResult<{
  readonly view: FollowThroughView
}>
