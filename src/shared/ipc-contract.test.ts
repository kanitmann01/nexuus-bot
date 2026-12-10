import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ipcErrorSchema, ipcResultSchema } from './ipc-contract'

describe('the IPC error contract', () => {
  it('accepts an error with no field and one with each control name', () => {
    expect(ipcErrorSchema.safeParse({ code: 'MODEL_NETWORK', message: 'x' }).success).toBe(true)
    for (const field of ['base-url', 'model', 'key']) {
      expect(ipcErrorSchema.safeParse({ code: 'MODEL_NETWORK', message: 'x', field }).success).toBe(
        true,
      )
    }
  })

  it('rejects a field the renderer has no control for', () => {
    expect(
      ipcErrorSchema.safeParse({ code: 'MODEL_NETWORK', message: 'x', field: 'prompt' }).success,
    ).toBe(false)
  })

  it('carries the field through the result envelope', () => {
    const result = ipcResultSchema(z.string())
    expect(
      result.safeParse({
        ok: false,
        error: { code: 'MODEL_UNAUTHORIZED', message: 'x', field: 'key' },
      }).success,
    ).toBe(true)
  })
})
