import { describe, expect, it } from 'vitest'
import type { PluginRunResult, PluginSummary } from '../../shared/plugins'
import type { NavigationTargets } from '../security'
import { handlePluginListRequest, handlePluginRunRequest } from './plugin-ipc'
import { PluginRunError } from './runner'

const appFileUrl = 'file:///app/renderer/index.html'
const navigationTargets: NavigationTargets = { appFileUrl, devServerUrl: 'http://localhost:5173' }

const summary: PluginSummary = {
  id: 'demo',
  name: 'Demo',
  version: '1.0.0',
  publisher: 'acme',
  category: 'demo',
  enabled: true,
  eligible: true,
  reasons: [],
}

const card: PluginRunResult = {
  pluginId: 'demo',
  version: '1.0.0',
  state: 'ok',
  cause: '',
  checkedAt: '2026-11-15T12:00:00+00:00',
  elements: [{ kind: 'metric', state: 'ok', value: '42', label: 'Total' }],
  source: {
    type: 'json-watch',
    state: 'ok',
    reason: 'ok',
    human: 'Read $.total.',
    checkedAt: '2026-11-15T12:00:00+00:00',
  },
}

describe('plugin IPC handlers', () => {
  it('refuses a sender that is not the app renderer', () => {
    expect(
      handlePluginListRequest({
        senderUrl: 'https://evil.example/',
        payload: undefined,
        navigationTargets,
        list: () => [],
      }),
    ).toEqual({ ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } })
    expect(
      handlePluginRunRequest({
        senderUrl: null,
        payload: { pluginId: 'demo' },
        navigationTargets,
        run: () => card,
      }),
    ).toEqual({ ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } })
  })

  it('lists plugins for a trusted sender', () => {
    expect(
      handlePluginListRequest({
        senderUrl: appFileUrl,
        payload: undefined,
        navigationTargets,
        list: () => [summary],
      }),
    ).toEqual({ ok: true, data: [summary] })
  })

  it('validates the run payload', () => {
    for (const payload of [undefined, {}, { pluginId: '../bad' }, { pluginId: 'demo', extra: 1 }]) {
      expect(
        handlePluginRunRequest({
          senderUrl: appFileUrl,
          payload,
          navigationTargets,
          run: () => card,
        }),
      ).toEqual({ ok: false, error: { code: 'INVALID_PAYLOAD', message: expect.any(String) } })
    }
  })

  it('returns the card for a valid run', () => {
    expect(
      handlePluginRunRequest({
        senderUrl: appFileUrl,
        payload: { pluginId: 'demo' },
        navigationTargets,
        run: () => card,
      }),
    ).toEqual({ ok: true, data: card })
  })

  it('keeps the runner refusal code and turns an unexpected error into INTERNAL', () => {
    expect(
      handlePluginRunRequest({
        senderUrl: appFileUrl,
        payload: { pluginId: 'demo' },
        navigationTargets,
        run: () => {
          throw new PluginRunError('PLUGIN_UNTRUSTED', 'not trusted')
        },
      }),
    ).toEqual({ ok: false, error: { code: 'PLUGIN_UNTRUSTED', message: 'not trusted' } })
    expect(
      handlePluginRunRequest({
        senderUrl: appFileUrl,
        payload: { pluginId: 'demo' },
        navigationTargets,
        run: () => {
          throw new Error('boom')
        },
      }),
    ).toEqual({ ok: false, error: { code: 'INTERNAL', message: expect.any(String) } })
  })
})
