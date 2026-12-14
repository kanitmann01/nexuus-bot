import { z } from 'zod'
import { ipcResultSchema } from './ipc-contract'

/**
 * The supervised agent loop's status surface, shared by main, preload and
 * renderer. Epoch milliseconds. One pass at a time runs in this process;
 * `lastSteps` is the remembered outcome of the last completed pass.
 */

export const loopStepRowSchema = z.strictObject({
  name: z.string().min(1).max(64),
  ok: z.boolean(),
  ms: z.number().int().nonnegative(),
  note: z.string().max(200),
})
export type LoopStepRow = z.infer<typeof loopStepRowSchema>

export const loopStatusSchema = z.strictObject({
  enabled: z.boolean(),
  intervalMinutes: z.number().int().nonnegative(),
  lastRunTs: z.number().int().nonnegative().nullable(),
  nextRunTs: z.number().int().nonnegative().nullable(),
  running: z.boolean(),
  currentStep: z.string().max(64).nullable(),
  lastOk: z.boolean().nullable(),
  lastSteps: z.array(loopStepRowSchema).max(32),
})
export type LoopStatus = z.infer<typeof loopStatusSchema>

/** `loop:status` and `loop:run-now` take no arguments. */
export const loopStatusRequestSchema = z.strictObject({})
export const loopRunNowRequestSchema = z.strictObject({})

export const loopStatusResultSchema = ipcResultSchema(loopStatusSchema)
export type LoopStatusResult = z.infer<typeof loopStatusResultSchema>

export const loopRunNowDataSchema = z.strictObject({ started: z.boolean() })
export type LoopRunNowData = z.infer<typeof loopRunNowDataSchema>

export const loopRunNowResultSchema = ipcResultSchema(loopRunNowDataSchema)
export type LoopRunNowResult = z.infer<typeof loopRunNowResultSchema>
