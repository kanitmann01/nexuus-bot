// @vitest-environment node
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { AppInfo } from '../shared/ipc-contract'
import { handleGetVersion } from './ipc'
import type { NavigationTargets } from './security'

const appFileUrl = pathToFileURL('C:/app/out/renderer/index.html').toString()
const devServerUrl = 'http://localhost:5173'

const navigationTargets: NavigationTargets = { appFileUrl, devServerUrl }

const appInfo: AppInfo = {
  version: '1.2.3',
  electron: '45.6.1',
  chrome: '140.0.0.0',
  node: '24.0.0',
  platform: 'win32',
}

const request = (overrides: {
  senderUrl?: string | null
  payload?: unknown
}): ReturnType<typeof handleGetVersion> =>
  handleGetVersion({
    senderUrl: overrides.senderUrl === undefined ? appFileUrl : overrides.senderUrl,
    payload: overrides.payload,
    appInfo,
    navigationTargets,
  })

describe('handleGetVersion', () => {
  it('returns the app info for the trusted app file sender', () => {
    expect(request({})).toEqual({ ok: true, data: appInfo })
  })

  it('returns the app info for a page on the dev server origin', () => {
    expect(request({ senderUrl: `${devServerUrl}/src/index.html` })).toEqual({
      ok: true,
      data: appInfo,
    })
  })

  it('rejects a foreign sender before looking at the payload', () => {
    expect(request({ senderUrl: 'https://evil.example/', payload: { injected: true } })).toEqual({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) },
    })
  })

  it('rejects a request without a sender frame', () => {
    const result = request({ senderUrl: null })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('UNTRUSTED_SENDER')
    }
  })

  it('rejects a payload that does not match the zod schema', () => {
    const result = request({ payload: { unexpected: true } })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('INVALID_PAYLOAD')
    }
  })
})
