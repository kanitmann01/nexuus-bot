// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { handleClearSampleDesk, handleUseSampleDesk } from './ipc'

const appFileUrl = 'file:///C:/app/out/renderer/index.html'
const navigationTargets = { appFileUrl, devServerUrl: undefined }

const sampleDesk = {
  use: vi.fn(() => ({ path: 'C:/app/sample-desk', active: true })),
  clear: vi.fn(() => ({ cleared: true })),
  isActive: vi.fn(() => true),
}

const input = (overrides: {
  senderUrl?: string | null
  payload?: unknown
  sampleDesk?: typeof sampleDesk | undefined
}) => ({
  senderUrl: overrides.senderUrl === undefined ? appFileUrl : overrides.senderUrl,
  payload: overrides.payload,
  navigationTargets,
  sampleDesk: 'sampleDesk' in overrides ? overrides.sampleDesk : sampleDesk,
})

describe('sample desk IPC', () => {
  it('refuses an untrusted sender for both calls', () => {
    for (const handler of [handleUseSampleDesk, handleClearSampleDesk]) {
      expect(handler(input({ senderUrl: 'https://evil.example' }))).toEqual({
        ok: false,
        error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) },
      })
    }
  })

  it('refuses a payload the contract does not describe', () => {
    for (const handler of [handleUseSampleDesk, handleClearSampleDesk]) {
      expect(handler(input({ payload: { path: 'C:/somewhere' } }))).toEqual({
        ok: false,
        error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
      })
    }
  })

  it('answers INTERNAL when the sample desk is unavailable', () => {
    for (const handler of [handleUseSampleDesk, handleClearSampleDesk]) {
      expect(handler(input({ sampleDesk: undefined }))).toEqual({
        ok: false,
        error: { code: 'INTERNAL', message: expect.any(String) },
      })
    }
  })

  it('uses and clears through the main-process sample desk', () => {
    expect(handleUseSampleDesk(input({}))).toEqual({
      ok: true,
      data: { path: 'C:/app/sample-desk', active: true },
    })
    expect(handleClearSampleDesk(input({}))).toEqual({ ok: true, data: { cleared: true } })
  })
})
