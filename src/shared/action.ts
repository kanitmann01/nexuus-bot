import { z } from 'zod'

/**
 * The closed action set for #41. Only `inbox.mark_read` ships; the item id is
 * the target identity, so it is matched verbatim against a fixed alphabet and
 * never trimmed or coerced.
 */
export const actionItemIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/)

export const actionNameSchema = z.literal('inbox.mark_read')

export const actionPayloadSchema = z.strictObject({
  action: actionNameSchema,
  params: z.strictObject({ itemId: actionItemIdSchema }),
})

export type ActionPayload = z.infer<typeof actionPayloadSchema>

/** Main generates proposal ids as UUIDv4; they are never model- or renderer-chosen. */
export const proposalIdSchema = z.uuid({ version: 'v4' })

/** Lowercase hex SHA-256 of the canonical `{ action, params }` payload. */
export const payloadHashSchema = z.string().regex(/^[0-9a-f]{64}$/)

/** What main publishes on `action:proposed`. Notification only, never authority. */
export const proposalSchema = z.strictObject({
  proposalId: proposalIdSchema,
  requestId: proposalIdSchema,
  action: actionNameSchema,
  params: z.strictObject({ itemId: actionItemIdSchema }),
  payloadHash: payloadHashSchema,
})

export type Proposal = z.infer<typeof proposalSchema>

/** Approve/dismiss echo only the proposal id and its binding hash. */
export const approveActionRequestSchema = z.strictObject({
  proposalId: proposalIdSchema,
  payloadHash: payloadHashSchema,
})

export type ApproveActionRequest = z.infer<typeof approveActionRequestSchema>

export const dismissActionRequestSchema = approveActionRequestSchema

export type DismissActionRequest = z.infer<typeof dismissActionRequestSchema>

export const approveActionDataSchema = z.strictObject({
  proposalId: proposalIdSchema,
  status: z.enum(['executed', 'cancelled']),
})

export type ApproveActionData = z.infer<typeof approveActionDataSchema>

export const dismissActionDataSchema = z.strictObject({
  proposalId: proposalIdSchema,
  status: z.literal('dismissed'),
})

export type DismissActionData = z.infer<typeof dismissActionDataSchema>
