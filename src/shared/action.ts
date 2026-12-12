import { z } from 'zod'
import { commitmentTextSchema } from './commitment'
import { MAIL_THREAD_ITEM_PREFIX } from './mail'

/**
 * The closed action set the agent may propose. Every action is local and
 * reversible enough to need an explicit approval; a proposal is never authority
 * to execute it, only a request that main decides on.
 */

/** Inbox ids are matched verbatim against a fixed alphabet, never trimmed. */
export const actionItemIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/)

/** A commitment is addressed by the uuid the store gave it. */
export const commitmentIdSchema = z.string().uuid()

const inboxMarkReadParamsSchema = z.strictObject({ itemId: actionItemIdSchema })
const commitmentAddParamsSchema = z.strictObject({ text: commitmentTextSchema })
const commitmentChangeParamsSchema = z.strictObject({ commitmentId: commitmentIdSchema })

const isHighSurrogate = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdbff
const isLowSurrogate = (unit: number): boolean => unit >= 0xdc00 && unit <= 0xdfff

/**
 * Whether every surrogate in the string is paired. A lone surrogate cannot be
 * encoded (encodeURIComponent throws; a UTF-8 write turns it into U+FFFD), so
 * it is refused where it enters, not discovered after a draft was saved.
 */
export const isWellFormed = (value: string): boolean => {
  const native = (value as { isWellFormed?: () => boolean }).isWellFormed
  if (typeof native === 'function') return native.call(value)
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index)
    if (isHighSurrogate(unit)) {
      if (!isLowSurrogate(value.charCodeAt(index + 1))) return false
      index += 1
    } else if (isLowSurrogate(unit)) {
      return false
    }
  }
  return true
}

/**
 * Whether a string carries a control character (C0 range or DEL) outside the
 * allowed set. Headers allow none; a body allows its own line breaks and tabs.
 */
export const hasControl = (
  value: string,
  allowed: (code: number) => boolean = () => false,
): boolean => {
  for (const point of value) {
    const code = point.codePointAt(0) ?? 0
    if ((code <= 0x1f || code === 0x7f) && !allowed(code)) return true
  }
  return false
}

/** The one address shape accepted: ASCII only, one @, a dot in the domain. */
const ADDRESS = /^[A-Za-z0-9_+'-]+(?:\.[A-Za-z0-9_+'-]+)*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/

/**
 * The bare address inside a recipient value, or null when there is not exactly
 * one. One `<...>` group is allowed, as the last thing in the value, so a
 * display name may surround it. A second angle group, or a comma or semicolon
 * outside a quoted display name (an address list), is refused: the card, the
 * confirmation, the file and the compose link must all name the same address.
 */
export const extractAddress = (to: string): string | null => {
  const trimmed = to.trim()
  const withoutQuoted = trimmed.replace(/"(?:[^"\\]|\\.)*"/g, '""')
  if (withoutQuoted.includes(',') || withoutQuoted.includes(';')) return null
  const groups = [...trimmed.matchAll(/<([^<>]*)>/g)]
  if (groups.length > 1) return null
  if (groups.length === 1 && !trimmed.endsWith('>')) return null
  const address = (groups[0]?.[1] ?? trimmed).trim()
  return ADDRESS.test(address) ? address : null
}

/**
 * Field caps for a proposed mail action. They bound one model payload: a
 * recipient fits a long display name plus an address, a subject one line, and
 * a body stays short enough to read on a card.
 */
export const MAX_MAIL_TO = 320
export const MAX_MAIL_SUBJECT = 200
export const MAX_MAIL_BODY = 1000
/** How much of the body the approval card shows before it cuts with one ellipsis. */
export const MAIL_PREVIEW_MAX = 400

const mailToSchema = z
  .string()
  .trim()
  .min(3)
  .max(MAX_MAIL_TO)
  .refine(isWellFormed)
  .refine((value) => !hasControl(value))
  .refine((value) => extractAddress(value) !== null)
const mailSubjectSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_MAIL_SUBJECT)
  .refine(isWellFormed)
  .refine((value) => !hasControl(value))
const mailBodySchema = z
  .string()
  .trim()
  .min(1)
  .refine(isWellFormed)
  // A Windows line ending is mail, not a control character: CR before LF becomes
  // LF first, so the cap counts the body as it will be stored. After that a body
  // may break lines and indent; a lone CR stays refused.
  .transform((value) => value.replace(/\r\n/g, '\n'))
  .pipe(
    z
      .string()
      .max(MAX_MAIL_BODY)
      .refine((value) => !hasControl(value, (code) => code === 0x0a || code === 0x09)),
  )

/**
 * A mail thread's inbox id, matched verbatim: the mail watch owns the prefix
 * and a real id carries a colon and spaces, so the 32 character alphabet of
 * `actionItemIdSchema` cannot carry it. 4096 matches the mail IPC request.
 */
export const mailThreadItemIdSchema = z
  .string()
  .max(4096)
  .refine((value) => value.startsWith(MAIL_THREAD_ITEM_PREFIX))
  .refine((value) => value.length > MAIL_THREAD_ITEM_PREFIX.length)
  .refine(isWellFormed)
  .refine((value) => !hasControl(value))

const mailSendParamsSchema = z.strictObject({
  to: mailToSchema,
  subject: mailSubjectSchema,
  body: mailBodySchema,
})
const mailReplyParamsSchema = z.strictObject({
  itemId: mailThreadItemIdSchema,
  body: mailBodySchema,
})
const mailFileParamsSchema = z.strictObject({ itemId: mailThreadItemIdSchema })

/**
 * What main resolved for a reply when it published the proposal: the recipient,
 * the Re: subject and the message it answers. Main-owned, never model text, and
 * reused at execution so the approved target cannot change in between.
 */
export const mailReplyResolvedSchema = z.strictObject({
  to: mailToSchema,
  // 'Re: ' is four characters, so a legal 200 character thread subject is 204.
  subject: z
    .string()
    .min(1)
    .max(MAX_MAIL_SUBJECT + 4)
    .refine(isWellFormed)
    .refine((value) => !hasControl(value)),
  inReplyTo: z
    .string()
    .max(4096)
    .nullable()
    .refine((value) => value === null || (isWellFormed(value) && !hasControl(value))),
})

export type MailReplyResolved = z.infer<typeof mailReplyResolvedSchema>

export const actionPayloadSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('inbox.mark_read'), params: inboxMarkReadParamsSchema }),
  z.strictObject({ action: z.literal('commitment.add'), params: commitmentAddParamsSchema }),
  z.strictObject({
    action: z.literal('commitment.complete'),
    params: commitmentChangeParamsSchema,
  }),
  z.strictObject({ action: z.literal('commitment.dismiss'), params: commitmentChangeParamsSchema }),
  z.strictObject({ action: z.literal('mail.send'), params: mailSendParamsSchema }),
  z.strictObject({ action: z.literal('mail.reply'), params: mailReplyParamsSchema }),
  z.strictObject({ action: z.literal('mail.file'), params: mailFileParamsSchema }),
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
  z.strictObject({
    ...proposalFields,
    action: z.literal('mail.send'),
    params: mailSendParamsSchema,
  }),
  z.strictObject({
    ...proposalFields,
    action: z.literal('mail.reply'),
    params: mailReplyParamsSchema,
    // Resolved by main when the proposal was made; the model never supplies it.
    reply: mailReplyResolvedSchema,
  }),
  z.strictObject({
    ...proposalFields,
    action: z.literal('mail.file'),
    params: mailFileParamsSchema,
  }),
])

export type Proposal = z.infer<typeof proposalSchema>

/**
 * The identity a proposal is about, recorded with the owner's decision. A
 * decided draft is durable by its whole content: recipient and subject alone
 * would silence every later draft to the same person, and a reply or file by
 * the thread alone would silence later work on it. Components are a JSON
 * array, so no separator inside a value can make two targets look alike.
 */
export const proposalTarget = (payload: ActionPayload): string => {
  switch (payload.action) {
    case 'inbox.mark_read':
      return payload.params.itemId
    case 'commitment.add':
      return payload.params.text
    case 'mail.send':
      return JSON.stringify([payload.params.to, payload.params.subject, payload.params.body])
    case 'mail.reply':
      return JSON.stringify([payload.params.itemId, payload.params.body])
    case 'mail.file':
      return payload.params.itemId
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
  /** `saved`: the local effect happened (a draft is on disk), the hand-off did not. */
  status: z.enum(['executed', 'cancelled', 'saved']),
})

export type ApproveActionData = z.infer<typeof approveActionDataSchema>

export const dismissActionDataSchema = z.strictObject({
  proposalId: proposalIdSchema,
  status: z.literal('dismissed'),
})

export type DismissActionData = z.infer<typeof dismissActionDataSchema>
