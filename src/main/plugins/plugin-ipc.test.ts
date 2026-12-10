import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { MarketplaceEntry, PluginRunResult, PluginSummary } from '../../shared/plugins'
import type { NavigationTargets } from '../security'
import { MarketplaceError } from './marketplace'
import {
  handleMarketplaceInstallRequest,
  handleMarketplaceListRequest,
  handlePluginListRequest,
  handlePluginRunRequest,
  handlePluginSetEnabledRequest,
} from './plugin-ipc'
import { createPluginHost } from './plugin-service'
import { RegistryError, treeDigest, writeLock } from './registry'
import { PluginRunError } from './runner'
import { TrustError } from './trust'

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

describe('plugin:run end to end', () => {
  const dirs: string[] = []
  const tempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'nexuus-plugin-e2e-'))
    dirs.push(dir)
    return dir
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  const install = (pluginId: string, risk: string): { installRoot: string; workspace: string } => {
    const installRoot = tempDir()
    const workspace = tempDir()
    const versionDir = join(installRoot, `${pluginId}-1.0.0`)
    mkdirSync(versionDir, { recursive: true })
    writeFileSync(join(workspace, 'numbers.json'), JSON.stringify({ total: 42 }))
    writeFileSync(
      join(versionDir, 'manifest.json'),
      JSON.stringify({
        id: pluginId,
        name: pluginId,
        version: '1.0.0',
        publisher: 'acme',
        category: 'demo',
        risk,
        permissions: { filesystem: { read: [`${workspace}/*.json`], write: [] } },
        contributes: {
          widgets: [
            {
              id: pluginId,
              dataSource: {
                type: 'json-watch',
                file: `${workspace}/numbers.json`,
                selector: '$.total',
              },
              render: { type: 'ui-schema', file: 'widget.ui.json' },
            },
          ],
        },
      }),
    )
    writeFileSync(
      join(versionDir, 'widget.ui.json'),
      JSON.stringify({ elements: [{ type: 'metric', label: 'Total', binding: 'value' }] }),
    )
    writeLock(installRoot, pluginId, '1.0.0', treeDigest(versionDir), { publisher: 'acme' })
    return { installRoot, workspace }
  }

  const hostFor = (installRoot: string, workspace: string) => {
    const marketplaceDir = tempDir()
    writeFileSync(
      join(marketplaceDir, 'policy.json'),
      JSON.stringify({ mode: 'curated', riskCeiling: 'T1', requireSignatures: false }),
    )
    return createPluginHost({
      installRoot,
      marketplaceDir,
      workspaceDir: () => workspace,
    })
  }

  it('runs a real plugin through the IPC handler with no stub', () => {
    const { installRoot, workspace } = install('demo', 'T0')
    const host = hostFor(installRoot, workspace)
    const response = handlePluginRunRequest({
      senderUrl: appFileUrl,
      payload: { pluginId: 'demo' },
      navigationTargets,
      run: host.run,
    })
    expect(response).toMatchObject({
      ok: true,
      data: {
        pluginId: 'demo',
        version: '1.0.0',
        state: 'ok',
        elements: [{ kind: 'metric', value: '42', label: 'Total' }],
      },
    })
  })

  it('refuses a high-risk plugin above the policy ceiling', () => {
    const { installRoot, workspace } = install('risky', 'T3')
    const host = hostFor(installRoot, workspace)
    const response = handlePluginRunRequest({
      senderUrl: appFileUrl,
      payload: { pluginId: 'risky' },
      navigationTargets,
      run: host.run,
    })
    expect(response.ok).toBe(false)
    if (response.ok) throw new Error('expected a refusal')
    expect(response.error.code).toBe('PLUGIN_INELIGIBLE')
    expect(response.error.message).toContain('policy:risk-ceiling')
  })
})

describe('marketplace IPC handlers', () => {
  const entry: MarketplaceEntry = {
    id: 'demo',
    name: 'Demo',
    version: '1.0.0',
    publisher: 'acme',
    category: 'demo',
    risk: 'T1',
    summary: 'First release',
    installed: false,
    enabled: false,
    eligible: true,
    reasons: [],
  }

  it('refuses a sender that is not the app renderer on every marketplace channel', () => {
    const senderUrl = 'https://evil.example/'
    expect(
      handleMarketplaceListRequest({
        senderUrl,
        payload: undefined,
        navigationTargets,
        list: () => [],
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNTRUSTED_SENDER' } })
    expect(
      handleMarketplaceInstallRequest({
        senderUrl,
        payload: { pluginId: 'demo' },
        navigationTargets,
        install: () => [],
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNTRUSTED_SENDER' } })
    expect(
      handlePluginSetEnabledRequest({
        senderUrl,
        payload: { pluginId: 'demo', enabled: true },
        navigationTargets,
        setEnabled: () => [],
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNTRUSTED_SENDER' } })
  })

  it('validates every marketplace payload before doing work', () => {
    let called = false
    for (const payload of [undefined, { pluginId: '../bad' }, { pluginId: 'demo', extra: 1 }]) {
      expect(
        handleMarketplaceInstallRequest({
          senderUrl: appFileUrl,
          payload,
          navigationTargets,
          install: () => {
            called = true
            return []
          },
        }),
      ).toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })
    }
    expect(
      handlePluginSetEnabledRequest({
        senderUrl: appFileUrl,
        payload: { pluginId: 'demo', enabled: 'yes' },
        navigationTargets,
        setEnabled: () => [],
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })
    expect(called).toBe(false)
  })

  it('returns the refreshed catalog for list, install and enable', () => {
    expect(
      handleMarketplaceListRequest({
        senderUrl: appFileUrl,
        payload: undefined,
        navigationTargets,
        list: () => [entry],
      }),
    ).toEqual({ ok: true, data: [entry] })
    expect(
      handleMarketplaceInstallRequest({
        senderUrl: appFileUrl,
        payload: { pluginId: 'demo' },
        navigationTargets,
        install: (pluginId) => [{ ...entry, id: pluginId, installed: true }],
      }),
    ).toMatchObject({ ok: true, data: [{ id: 'demo', installed: true }] })
    expect(
      handlePluginSetEnabledRequest({
        senderUrl: appFileUrl,
        payload: { pluginId: 'demo', enabled: true },
        navigationTargets,
        setEnabled: (pluginId, enabled) => [{ ...entry, id: pluginId, enabled }],
      }),
    ).toMatchObject({ ok: true, data: [{ enabled: true }] })
  })

  it('maps trust, catalog and registry failures onto typed codes', () => {
    const cases: [unknown, string][] = [
      [new TrustError('trust:bad-signature', 'tampered'), 'PLUGIN_UNTRUSTED'],
      [new MarketplaceError('marketplace:unavailable', 'no catalog'), 'MARKETPLACE_UNAVAILABLE'],
      [new MarketplaceError('plugin:not-installed', 'missing'), 'PLUGIN_NOT_INSTALLED'],
      [new MarketplaceError('plugin:ineligible', 'revoked'), 'PLUGIN_INELIGIBLE'],
      [new MarketplaceError('plugin:untrusted', 'no trust'), 'PLUGIN_UNTRUSTED'],
      [new RegistryError('install:hash-mismatch', 'changed'), 'PLUGIN_INSTALL_FAILED'],
      [new Error('boom'), 'INTERNAL'],
    ]
    for (const [thrown, code] of cases) {
      expect(
        handleMarketplaceInstallRequest({
          senderUrl: appFileUrl,
          payload: { pluginId: 'demo' },
          navigationTargets,
          install: () => {
            throw thrown
          },
        }),
      ).toMatchObject({ ok: false, error: { code } })
    }
  })
})
