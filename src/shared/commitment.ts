import { z } from 'zod'

/**
 * The commitments contract: what Kanit said he would do, kept until he finishes
 * it or sets it aside. The agent reads and proposes them; the store owns them.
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

/** Reading the commitments takes no arguments. */
export const commitmentListRequestSchema = z.strictObject({})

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
