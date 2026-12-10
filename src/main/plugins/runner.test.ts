import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultPolicy } from './eligibility'
import { treeDigest, writeLock } from './registry'
import { listPlugins, PluginRunError, readPluginState, runPlugin } from './runner'
import { type PublisherCert, type ReleaseStatement, TrustError, type TrustVerifier } from './trust'

const tempDirs: string[] = []
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-runner-'))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const trustFor = (digest: string): TrustVerifier => ({
  check: () => undefined,
  certFor: () => ({ publisherId: 'acme', keyId: 'key-1' }) as unknown as PublisherCert,
  verifyRelease: () => ({ digest }) as unknown as ReleaseStatement,
  verifyPin: () => undefined,
})

const badTrustFor = (digest: string): TrustVerifier => ({
  ...trustFor(digest),
  verifyRelease: () => {
    throw new TrustError('trust:unsigned', 'no signed release statement')
  },
})

interface Installed {
  readonly installRoot: string
  readonly workspace: string
  readonly dataFile: string
  readonly versionDir: string
  readonly sha: string
}

const install = (
  overrides: {
    manifest?: Record<string, unknown>
    schema?: Record<string, unknown>
    data?: unknown
    sha?: string
  } = {},
): Installed => {
  const installRoot = tempDir()
  const workspace = tempDir()
  const versionDir = join(installRoot, 'demo-1.0.0')
  mkdirSync(versionDir, { recursive: true })
  const dataFile = join(workspace, 'numbers.json')
  writeFileSync(dataFile, JSON.stringify(overrides.data ?? { sales: { total: 42 } }))
  const manifest = {
    id: 'demo',
    name: 'Demo',
    version: '1.0.0',
    publisher: 'acme',
    category: 'demo',
    permissions: { filesystem: { read: [`${workspace}/*.json`], write: [] } },
    contributes: {
      widgets: [
        {
          id: 'demo',
          dataSource: {
            type: 'json-watch',
            file: `${workspace}/numbers.json`,
            selector: '$.sales.total',
          },
          render: { type: 'ui-schema', file: 'widget.ui.json' },
        },
      ],
    },
    ...(overrides.manifest ?? {}),
  }
  writeFileSync(join(versionDir, 'manifest.json'), JSON.stringify(manifest))
  writeFileSync(
    join(versionDir, 'widget.ui.json'),
    JSON.stringify(
      overrides.schema ?? {
        elements: [
          { type: 'metric', label: 'Total', binding: 'value' },
          { type: 'status', binding: 'tone' },
        ],
      },
    ),
  )
  const sha = overrides.sha ?? treeDigest(versionDir)
  writeLock(installRoot, 'demo', '1.0.0', sha, { publisher: 'acme' })
  return { installRoot, workspace, dataFile, versionDir, sha }
}

const expectRunCode = (run: () => unknown, code: string): void => {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(PluginRunError)
    expect((error as PluginRunError).code).toBe(code)
    return
  }
  throw new Error(`expected ${code}`)
}

const run = (installed: Installed, extra: Record<string, unknown> = {}) =>
  runPlugin({
    installRoot: installed.installRoot,
    pluginId: 'demo',
    workspaceDir: installed.workspace,
    now: Date.parse('2026-11-15T12:00:00+00:00'),
    trust: trustFor(installed.sha),
    riskTiers: { demo: 'T1' },
    ...extra,
  })

describe('runPlugin', () => {
  it('loads a plugin from the registry and returns its rendered card', () => {
    const installed = install()
    const card = run(installed)
    expect(card.pluginId).toBe('demo')
    expect(card.version).toBe('1.0.0')
    expect(card.state).toBe('ok')
    expect(card.source.type).toBe('json-watch')
    expect(card.elements).toEqual([
      { kind: 'metric', state: 'ok', value: '42', label: 'Total' },
      { kind: 'status', state: 'blank', text: '', reason: 'no value for binding tone', tone: 'ok' },
    ])
  })

  it('refuses an uninstalled plugin', () => {
    const installed = install()
    expectRunCode(
      () =>
        runPlugin({
          installRoot: installed.installRoot,
          pluginId: 'missing',
          workspaceDir: installed.workspace,
        }),
      'PLUGIN_NOT_INSTALLED',
    )
  })

  it('refuses content that no longer matches the pinned digest', () => {
    const installed = install()
    writeFileSync(
      join(installed.versionDir, 'manifest.json'),
      '{"id":"demo","version":"1.0.0","x":1}',
    )
    expectRunCode(() => run(installed), 'PLUGIN_TAMPERED')
  })

  it('refuses a signed release whose digest is not the installed content', () => {
    const installed = install()
    expectRunCode(() => run(installed, { trust: trustFor('0'.repeat(64)) }), 'PLUGIN_TAMPERED')
  })

  it('refuses a lock entry that would escape the install root', () => {
    const installed = install()
    writeFileSync(
      join(installed.installRoot, 'lock.json'),
      JSON.stringify({
        plugins: { demo: { version: '../../escape', sha256: '0'.repeat(64) } },
      }),
    )
    expectRunCode(() => run(installed), 'PLUGIN_NOT_INSTALLED')
  })

  it('refuses a plugin whose risk tier is above the policy ceiling', () => {
    const installed = install()
    const policy = { ...defaultPolicy(['windows']), riskCeiling: 'T1' }
    expectRunCode(() => run(installed, { policy, riskTiers: { demo: 'T3' } }), 'PLUGIN_INELIGIBLE')
  })

  it('refuses a bad or missing signature and never runs the source', () => {
    const installed = install()
    expectRunCode(() => run(installed, { trust: badTrustFor(installed.sha) }), 'PLUGIN_UNTRUSTED')
    // Without a trust store the default policy requires a signature.
    expectRunCode(() => run(installed, { trust: undefined }), 'PLUGIN_INELIGIBLE')
  })

  it('refuses a broken trust store even when the policy does not require signatures', () => {
    const installed = install()
    const broken: TrustVerifier = {
      ...trustFor(installed.sha),
      check: () => {
        throw new TrustError('trust:no-anchor', 'the trust store could not be loaded')
      },
    }
    const policy = { ...defaultPolicy(['windows']), requireSignatures: false }
    expectRunCode(() => run(installed, { trust: broken, policy }), 'PLUGIN_UNTRUSTED')
  })

  it('refuses a kill-switched, yanked or quarantined plugin', () => {
    const installed = install()
    const policy = { ...defaultPolicy(['windows']), killSwitch: ['demo'] }
    expectRunCode(() => run(installed, { policy }), 'PLUGIN_INELIGIBLE')

    const marketplace = tempDir()
    writeFileSync(
      join(marketplace, 'governance.json'),
      JSON.stringify({ plugins: { demo: { yanked: { version: '1.0.0' } } } }),
    )
    expectRunCode(() => run(installed, { marketplaceDir: marketplace }), 'PLUGIN_INELIGIBLE')

    const quarantined = tempDir()
    writeFileSync(
      join(quarantined, 'governance.json'),
      JSON.stringify({
        plugins: { demo: { quarantined: { version: '1.0.0', reason: 'review' } } },
      }),
    )
    expectRunCode(() => run(installed, { marketplaceDir: quarantined }), 'PLUGIN_INELIGIBLE')

    // The catalog's own yank flag reaches the runner too, not only the install.
    expectRunCode(
      () => run(installed, { yankedReleases: new Set(['demo@1.0.0']) }),
      'PLUGIN_INELIGIBLE',
    )
  })

  it('refuses a disabled plugin', () => {
    const installed = install()
    writeFileSync(
      join(installed.installRoot, 'plugin-state.json'),
      JSON.stringify({ plugins: { demo: { enabled: false } } }),
    )
    expect(readPluginState(installed.installRoot).plugins.demo).toEqual({ enabled: false })
    expectRunCode(() => run(installed), 'PLUGIN_INELIGIBLE')
  })

  it('returns an honest blank card when the source has nothing real', () => {
    const installed = install({ data: { other: 1 } })
    const card = run(installed)
    expect(card.state).toBe('blank')
    expect(card.elements).toEqual([])
    expect(card.cause).toContain('found no value')
  })

  it('returns a blank card for a plugin with no widget', () => {
    const installed = install({ manifest: { contributes: {} } })
    const card = run(installed)
    expect(card.state).toBe('blank')
    expect(card.cause).toContain('adds no card')
  })

  it('lists installed plugins with eligibility', () => {
    const installed = install()
    expect(
      listPlugins({
        installRoot: installed.installRoot,
        trust: trustFor(installed.sha),
        riskTiers: { demo: 'T1' },
      }),
    ).toEqual([
      {
        id: 'demo',
        name: 'Demo',
        version: '1.0.0',
        publisher: 'acme',
        category: 'demo',
        enabled: true,
        eligible: true,
        reasons: [],
      },
    ])
    writeFileSync(
      join(installed.installRoot, 'plugin-state.json'),
      JSON.stringify({ plugins: { demo: { enabled: false } } }),
    )
    const disabled = listPlugins({
      installRoot: installed.installRoot,
      trust: trustFor(installed.sha),
      riskTiers: { demo: 'T1' },
    })
    expect(disabled[0]?.eligible).toBe(false)
    expect(disabled[0]?.reasons[0]?.code).toBe('plugin:disabled')
  })

  it('does not report signed when the verified digest is not the installed tree', () => {
    const installed = install()
    const summaries = listPlugins({
      installRoot: installed.installRoot,
      trust: trustFor('0'.repeat(64)),
      riskTiers: { demo: 'T1' },
    })
    expect(summaries[0]?.eligible).toBe(false)
    expect(summaries[0]?.reasons.map((reason) => reason.code)).toContain(
      'policy:signature-required',
    )
  })
})
