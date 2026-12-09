// @vitest-environment node
// The shipped deadlines are constants; only NEXUUS_EVAL=1 may widen them.
import { afterEach, describe, expect, it, vi } from 'vitest'

const load = async () => {
  vi.resetModules()
  return import('./deadlines')
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('ask deadlines', () => {
  it('ships 15 s idle and 120 s overall', async () => {
    vi.stubEnv('NEXUUS_EVAL', '')
    const deadlines = await load()
    expect([deadlines.ASK_IDLE_MS, deadlines.ASK_OVERALL_MS]).toEqual([15_000, 120_000])
    expect(deadlines.ASK_TIMEOUT_MESSAGES).toEqual({
      idle: expect.stringContaining('15 seconds'),
      overall: expect.stringContaining('120-second'),
    })
  })

  it('applies the eval overrides only with NEXUUS_EVAL=1', async () => {
    vi.stubEnv('NEXUUS_EVAL_IDLE_MS', '180000')
    vi.stubEnv('NEXUUS_EVAL_OVERALL_MS', '900000')
    expect((await load()).ASK_IDLE_MS).toBe(15_000)
    vi.stubEnv('NEXUUS_EVAL', '1')
    const deadlines = await load()
    expect([deadlines.ASK_IDLE_MS, deadlines.ASK_OVERALL_MS]).toEqual([180_000, 900_000])
    expect(deadlines.ASK_TIMEOUT_MESSAGES.idle).toContain('180 seconds')
    expect(deadlines.ASK_TIMEOUT_MESSAGES.overall).toContain('900-second')
  })

  it('ignores an empty, non-numeric or non-positive override', async () => {
    vi.stubEnv('NEXUUS_EVAL', '1')
    for (const value of ['', 'soon', '0', '-5']) {
      vi.stubEnv('NEXUUS_EVAL_IDLE_MS', value)
      expect((await load()).ASK_IDLE_MS).toBe(15_000)
    }
  })
})
