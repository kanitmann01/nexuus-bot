import { z } from 'zod'
import { type IpcResult, ipcErrorSchema } from './ipc-contract'
import { modelChatRequestSchema } from './model'

export const ASK_TRANSPORT_SILENCE_MS = 30_000

const id = z.string().uuid()
export const askRequestSchema = z.strictObject({
  requestId: id,
  question: modelChatRequestSchema.shape.prompt,
})
export const askCancelRequestSchema = z.strictObject({ requestId: id })
const base = { requestId: id, seq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }
export const askEventSchema = z.union([
  z.strictObject({ ...base, type: z.literal('progress') }),
  z.strictObject({ ...base, type: z.literal('chunk'), text: z.string().min(1) }),
  z.strictObject({
    ...base,
    type: z.literal('end'),
    reason: z.literal('complete'),
    sources: z.array(z.strictObject({ name: z.string().trim().min(1) })),
  }),
  z.strictObject({ ...base, type: z.literal('end'), reason: z.literal('cancelled') }),
  z.strictObject({
    ...base,
    type: z.literal('end'),
    reason: z.literal('error'),
    error: ipcErrorSchema.strict(),
  }),
])
export type AskRequest = z.infer<typeof askRequestSchema>
export type AskCancelRequest = z.infer<typeof askCancelRequestSchema>
export type AskEvent = z.infer<typeof askEventSchema>
export type AskStartResult = IpcResult<{ requestId: string }>
export type AskCancelResult = IpcResult<{ requestId: string; cancelled: boolean }>
