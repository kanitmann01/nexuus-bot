import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { PluginRunResult, PluginSummary } from '../../shared/plugins'
import type { NavigationTargets } from '../security'
import { handlePluginListRequest, handlePluginRunRequest } from './plugin-ipc'
import { createPluginHost } from './plugin-service'
import { treeDigest, writeLock } from './registry'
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
