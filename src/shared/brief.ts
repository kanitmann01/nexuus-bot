import { z } from 'zod'

/** Cents text: at most 128 digits (the row schema cap), so BigInt work stays bounded. */
const centsSchema = z.string().regex(/^-?\d{1,128}$/)
/** A delta of two capped amounts can reach 129 digits. */
const deltaCentsSchema = z.string().regex(/^-?\d{1,129}$/)

export const briefHighlightSchema = z.strictObject({
  kind: z.enum(['changed', 'added', 'removed']),
  id: z.string(),
  text: z.string(),
  /**
   * Exact integer cents for money rows. Absent only when a mapped amount
   * cannot be expressed in cents (never happens for a validated read); then
   * `amountText` carries the canonical text instead of a fabricated zero.
   */
  amountCents: centsSchema.optional(),
  /** The canonical amount text, present only when amountCents is absent. */
  amountText: z.string().optional(),
  deltaCents: deltaCentsSchema.nullable(),
})

export const briefCountsSchema = z.strictObject({
  added: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
})

export const briefWorkbookSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('missing'),
    reason: z.enum(['no_data_source', 'file_missing']),
    expectedPath: z.string(),
    /** A snapshot exists for this source, so its absence is a break, not a first look. */
    hadBaseline: z.boolean().optional(),
  }),
  z.strictObject({
    status: z.literal('invalid'),
    expectedPath: z.string(),
    /** The plain refusal reason (for example a mapping that no longer fits). */
    reason: z.string().optional(),
  }),
  z.strictObject({ status: z.literal('paused') }),
  z.strictObject({ status: z.literal('no-baseline') }),
  z.strictObject({
    status: z.literal('ok'),
    baselineCapturedAt: z.number().int().safe(),
    windowCovered: z.boolean(),
    counts: briefCountsSchema,
    highlights: z.array(briefHighlightSchema).max(3),
  }),
])

export const briefInboxItemSchema = z.strictObject({
  id: z.string(),
  title: z.string(),
  source: z.string(),
  receivedAt: z.number().int().safe(),
})

export const briefInboxSchema = z.strictObject({
  unreadCount: z.number().int().nonnegative(),
  items: z.array(briefInboxItemSchema).max(3),
})

const briefCallSchema = z.strictObject({ id: z.string(), purpose: z.literal('brief') })

/**
 * Why no model call could be made, so the desk can name the one thing that is
 * missing instead of a vague "connect me".
 */
export const briefNarrativeCauseSchema = z.enum([
  'no-endpoint',
  'no-key',
  'invalid-endpoint',
  'unreadable',
  'disabled',
  'sample',
])
export type BriefNarrativeCause = z.infer<typeof briefNarrativeCauseSchema>

export const briefNarrativeSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('ok'),
    text: z.string().min(1),
    call: briefCallSchema,
    manifest: z.array(z.string()),
  }),
  z.strictObject({
    status: z.literal('error'),
    message: z.string().min(1),
    call: briefCallSchema.nullable(),
    manifest: z.array(z.string()),
    retryable: z.boolean(),
    /** Present when no call was made; absent for a real model failure. */
    cause: briefNarrativeCauseSchema.optional(),
  }),
])

/**
 * The bounded commitment section: today's key meeting when a real breakdown
 * is already cached, its still-open tracked items, and how many owner
 * commitments are open. Absent when no cached breakdown exists, so a generic
 * fallback can never appear in the brief or its counts. The brief reads the
 * cache only and never makes a model call for this section.
 */
export const briefCommitmentSchema = z.strictObject({
  meetingUid: z.string(),
  meetingSummary: z.string(),
  /** Epoch milliseconds. */
  meetingStartsAt: z.number().int().safe(),
  tracked: z.literal(true),
  openItems: z.array(z.string()).max(5),
  ownerOpenCount: z.number().int().nonnegative(),
})
export type BriefCommitment = z.infer<typeof briefCommitmentSchema>

/**
 * The latest daily digest written by the loop digest step: its local day,
 * when it was written (epoch milliseconds), and its bounded text. Absent
 * before the first digest exists, so the Desk shows no digest section.
 */
export const briefDigestSchema = z.strictObject({
  day: z.string(),
  writtenAt: z.number().int().safe(),
  text: z.string().max(1200),
})
export type BriefDigest = z.infer<typeof briefDigestSchema>

export const briefSchema = z.strictObject({
  generatedAt: z.number().int().safe(),
  /** True when the desk is the labelled sample, never the user's own workbook. */
  sample: z.boolean().optional(),
  /** False when this desk reads locally until its owner requests an AI summary. */
  backgroundAi: z.literal(false).optional(),
  workbook: briefWorkbookSchema,
  inbox: briefInboxSchema,
  commitment: briefCommitmentSchema.optional(),
  digest: briefDigestSchema.optional(),
  narrative: briefNarrativeSchema.optional(),
})
export type Brief = z.infer<typeof briefSchema>
