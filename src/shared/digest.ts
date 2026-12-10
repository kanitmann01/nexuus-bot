import { z } from 'zod'
import { workItemSchema, workSourceStateSchema } from './work-view'

/**
 * The digest: what the day is asking of this person. It pools the commitments
 * they made with the changes the workbook, calendar and mail reported, so one
 * card answers "what is on me today" without a second ranking of its own.
 */

/** Longest commitment text, counted in code points so an emoji is one character. */
export const MAX_COMMITMENT_TEXT = 280

const withinTextLimit = (text: string): boolean => [...text].length <= MAX_COMMITMENT_TEXT
const textLimitMessage = `A commitment is at most ${MAX_COMMITMENT_TEXT} characters.`

/**
 * A commitment's text: one line, trimmed, with runs of whitespace folded to a
 * single space so a pasted paragraph cannot smuggle layout into the list.
 */
export const commitmentTextSchema = z
  .string()
  .trim()
  .min(1)
  .refine(withinTextLimit, { message: textLimitMessage })

/** A commitment is open until it is finished or set aside; neither is deleted. */
export const commitmentStatusSchema = z.enum(['active', 'done', 'dismissed'])
export type CommitmentStatus = z.infer<typeof commitmentStatusSchema>

export const commitmentSchema = z.strictObject({
  id: z.string().uuid(),
  // The cap is part of the stored shape too, so a hand-edited or older
  // document with an overlong row is refused rather than rendered whole.
  text: z.string().refine(withinTextLimit, { message: textLimitMessage }),
  status: commitmentStatusSchema,
  /** Epoch milliseconds. */
  createdAt: z.number().int().safe(),
  /** Epoch milliseconds; moves on every status change. */
  updatedAt: z.number().int().safe(),
})
export type Commitment = z.infer<typeof commitmentSchema>

/** The digest payload: open commitments first, then the pooled changes. */
export const digestSchema = z.strictObject({
  generatedAt: z.number().int().safe(),
  /** One plain sentence about what the digest holds together. */
  note: z.string(),
  commitments: z.array(commitmentSchema),
  changes: z.array(workItemSchema),
  /** Each source's own state, kept visible rather than folded into the note. */
  sources: z
    .array(workSourceStateSchema)
    .max(3)
    .refine((sources) => new Set(sources.map((source) => source.id)).size === sources.length, {
      message: 'Each source appears at most once.',
    }),
})
export type Digest = z.infer<typeof digestSchema>

/**
 * The digest request names the entries another card on the same screen already
 * renders, by their work-item key. It is a display partition, not a different
 * read: an omitted entry is still counted nowhere, but no source is dropped and
 * every entry the other card does not show stays here.
 *
 * The bounds are the request's, not the stores': a key longer than the cap is
 * left out by the caller rather than making the whole request invalid.
 */
export const MAX_OMIT_ENTRY = 4096
export const MAX_OMIT_ENTRIES = 200

export const digestGetRequestSchema = z.strictObject({
  omitEntries: z.array(z.string().min(1).max(MAX_OMIT_ENTRY)).max(MAX_OMIT_ENTRIES),
})
export type DigestGetRequest = z.infer<typeof digestGetRequestSchema>

export const commitmentAddRequestSchema = z.strictObject({ text: commitmentTextSchema })
export type CommitmentAddRequest = z.infer<typeof commitmentAddRequestSchema>

export const commitmentIdRequestSchema = z.strictObject({ id: z.string().uuid() })
export type CommitmentIdRequest = z.infer<typeof commitmentIdRequestSchema>

/**
 * The typed refusals of the commitment store, appended to the IPC error enum.
 * Declared here so the store and the shared contract cannot drift apart.
 */
export const commitmentErrorCodes = [
  'COMMITMENT_LIMIT',
  'COMMITMENT_NOT_FOUND',
  'COMMITMENT_NOT_ACTIVE',
  'COMMITMENT_TOO_LONG',
  'COMMITMENTS_UNAVAILABLE',
] as const
export type CommitmentErrorCode = (typeof commitmentErrorCodes)[number]
