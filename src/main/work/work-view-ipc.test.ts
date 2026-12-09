// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { WorkView } from '../../shared/work-view'
import { handleWorkViewRequest } from '../ipc'

const APP_URL = 'file:///C:/app/out/renderer/index.html'
const navigationTargets = { appFileUrl: APP_URL, devServerUrl: undefined }

const sample: WorkView = {
  generatedAt: 1_772_611_200_000,
  note: 'No unread messages.',
  sources: [
    { id: 'workbook', status: 'unavailable', count: 0, note: 'The workbook file was not found.' },
    { id: 'calendar', status: 'unavailable', count: 0, note: 'No calendar is connected.' },
    { id: 'mail', status: 'quiet', count: 0, note: 'No unread messages.' },
  ],
  items: [],
}

describe('handleWorkViewRequest', () => {
  it('answers a trusted sender with the combined view', () => {
    const result = handleWorkViewRequest({
      senderUrl: APP_URL,
      payload: {},
      navigationTargets,
      readWorkView: () => sample,
    })
    expect(result).toEqual({ ok: true, data: sample })
  })

  it('rejects a foreign or missing sender before reading anything', () => {
    const readWorkView = vi.fn(() => sample)
    const expected = { ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } }
    for (const senderUrl of ['https://evil.example/', null]) {
      expect(
        handleWorkViewRequest({ senderUrl, payload: {}, navigationTargets, readWorkView }),
      ).toEqual(expected)
    }
    expect(readWorkView).not.toHaveBeenCalled()
  })

  it('rejects a payload the contract does not describe', () => {
    const readWorkView = vi.fn(() => sample)
    expect(
      handleWorkViewRequest({
        senderUrl: APP_URL,
        payload: { path: 'C:/secret' },
        navigationTargets,
        readWorkView,
      }),
    ).toEqual({ ok: false, error: { code: 'INVALID_PAYLOAD', message: expect.any(String) } })
    expect(readWorkView).not.toHaveBeenCalled()
  })

  it('refuses to hand the renderer a view that breaks its schema', () => {
    expect(() =>
      handleWorkViewRequest({
        senderUrl: APP_URL,
        payload: {},
        navigationTargets,
        readWorkView: () => ({ ...sample, items: [{ key: '' }] }) as never,
      }),
    ).toThrow()
  })
})
