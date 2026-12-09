// @vitest-environment node
// The shipped deadlines are constants; only an eval process may widen them
// through NEXUUS_EVAL_* variables, and an invalid value falls back.
import { afterEach, describe, expect, it, vi } from 'vitest'

const load = async () => {
  vi.resetModules()
  return import('./deadlines')
}

const clear = (): void => {
  delete process.env.NEXUUS_EVAL_IDLE_MS
  delete process.env.NEXUUS_EVAL_OVERALL_MS
}

afterEach(() => {
  vi.unstubAllEnvs()
  clear()
  vi.resetModules()
})

describe('ask deadlines', () => {
  it('keeps the production defaults when no eval override is set', async () => {
    clear()
    const deadlines = await load()
    expect(deadlines.ASK_IDLE_MS).toBe(15_000)
    expect(deadlines.ASK_OVERALL_MS).toBe(120_000)
    expect(deadlines.ASK_TIMEOUT_MESSAGES.idle).toContain('15 seconds')
    expect(deadlines.ASK_TIMEOUT_MESSAGES.overall).toContain('120-second')
  })

  it('reads eval-only overrides and reports the effective values', async () => {
    vi.stubEnv('NEXUUS_EVAL_IDLE_MS', '180000')
    vi.stubEnv('NEXUUS_EVAL_OVERALL_MS', '900000')
    const deadlines = await load()
    expect(deadlines.ASK_IDLE_MS).toBe(180_000)
    expect(deadlines.ASK_OVERALL_MS).toBe(900_000)
    expect(deadlines.ASK_TIMEOUT_MESSAGES.idle).toContain('180 seconds')
    expect(deadlines.ASK_TIMEOUT_MESSAGES.overall).toContain('900-second')
  })

  it('ignores an empty, non-numeric or non-positive override', async () => {
    for (const value of ['', 'soon', '0', '-5']) {
      vi.stubEnv('NEXUUS_EVAL_IDLE_MS', value)
      const deadlines = await load()
      expect(deadlines.ASK_IDLE_MS).toBe(15_000)
    }
  })
})
