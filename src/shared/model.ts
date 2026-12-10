import { z } from 'zod'

/**
 * The model-call contract shared by the main process and the renderer.
 *
 * The main process owns the endpoint, the key and the HTTP call; the renderer
 * only ever sends a prompt and receives either the reply text or a typed error.
 * Keeping the error union here means both sides switch on the same `kind`
 * values instead of parsing message strings.
 */

/** One prompt sent to the configured OpenAI-compatible endpoint. */
export const modelChatRequestSchema = z.object({
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(32 * 1024),
})

export type ModelChatRequest = z.infer<typeof modelChatRequestSchema>

/** The assistant text and the model that produced it. */
export const modelReplySchema = z.object({
  text: z.string(),
  model: z.string(),
})

export type ModelReply = z.infer<typeof modelReplySchema>

/**
 * The typed failure union. `kind` is the only field a caller switches on;
 * `message` is short, user-facing and never contains a stack trace.
 */
export const modelErrorKindSchema = z.enum([
  'not-configured',
  'timeout',
  'unauthorized',
  'rate-limited',
  'invalid-response',
  'network',
  'provider-error',
])

export type ModelErrorKind = z.infer<typeof modelErrorKindSchema>

/**
 * The control a failure points at, when the main process can tell. It is part
 * of the error rather than parsed out of the message, so the UI never guesses.
 */
export const modelErrorFieldSchema = z.enum(['base-url', 'model', 'key'])

export type ModelErrorField = z.infer<typeof modelErrorFieldSchema>

export const modelErrorSchema = z.object({
  kind: modelErrorKindSchema,
  message: z.string(),
  /** Set only when the failure points at one control; never guessed from the message. */
  field: modelErrorFieldSchema.optional(),
})

export type ModelError = z.infer<typeof modelErrorSchema>

/** What one model call resolves with: expected failures never throw. */
export const modelChatOutcomeSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), data: modelReplySchema }),
  z.object({ ok: z.literal(false), error: modelErrorSchema }),
])

export type ModelChatOutcome = z.infer<typeof modelChatOutcomeSchema>
