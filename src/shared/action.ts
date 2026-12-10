import { z } from 'zod'
import { commitmentTextSchema } from './commitment'

/**
 * The closed action set the agent may propose. Every action is local and
 * reversible enough to need an explicit approval; a proposal is never authority
 * to execute it, only a request that main decides on.
 */

/** Inbox ids are matched verbatim against a fixed alphabet, never trimmed. */
export const actionItemIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/)

/** A commitment is addressed by the uuid the store gave it. */
export const commitmentIdSchema = z.string().uuid()

export const actionNameSchema = z.enum([
  'inbox.mark_read',
  'commitment.add',
  'commitment.complete',
  'commitment.dismiss',
])
export type ActionName = z.infer<typeof actionNameSchema>

const inboxMarkReadParamsSchema = z.strictObject({ itemId: actionItemIdSchema })
const commitmentAddParamsSchema = z.strictObject({ text: commitmentTextSchema })
const commitmentChangeParamsSchema = z.strictObject({ commitmentId: commitmentIdSchema })

export const actionPayloadSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('inbox.mark_read'), params: inboxMarkReadParamsSchema }),
  z.strictObject({ action: z.literal('commitment.add'), params: commitmentAddParamsSchema }),
  z.strictObject({
    action: z.literal('commitment.complete'),
    params: commitmentChangeParamsSchema,
  }),
  z.strictObject({ action: z.literal('commitment.dismiss'), params: commitmentChangeParamsSchema }),
])

export type ActionPayload = z.infer<typeof actionPayloadSchema>

/** Main generates proposal ids as UUIDv4; they are never model- or renderer-chosen. */
export const proposalIdSchema = z.uuid({ version: 'v4' })

/** Lowercase hex SHA-256 of the canonical `{ action, params }` payload. */
export const payloadHashSchema = z.string().regex(/^[0-9a-f]{64}$/)

const proposalFields = {
  proposalId: proposalIdSchema,
  requestId: proposalIdSchema,
  payloadHash: payloadHashSchema,
}

/** What main publishes on `action:proposed`. Notification only, never authority. */
export const proposalSchema = z.discriminatedUnion('action', [
  z.strictObject({
    ...proposalFields,
    action: z.literal('inbox.mark_read'),
    params: inboxMarkReadParamsSchema,
  }),
  z.strictObject({
    ...proposalFields,
    action: z.literal('commitment.add'),
    params: commitmentAddParamsSchema,
  }),
  z.strictObject({
    ...proposalFields,
    action: z.literal('commitment.complete'),
    params: commitmentChangeParamsSchema,
  }),
  z.strictObject({
    ...proposalFields,
    action: z.literal('commitment.dismiss'),
    params: commitmentChangeParamsSchema,
  }),
])

export type Proposal = z.infer<typeof proposalSchema>

/** The identity a proposal is about, recorded with the owner's decision. */
export const proposalTarget = (payload: ActionPayload): string => {
  switch (payload.action) {
    case 'inbox.mark_read':
      return payload.params.itemId
    case 'commitment.add':
      return payload.params.text
    default:
      return payload.params.commitmentId
  }
}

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
