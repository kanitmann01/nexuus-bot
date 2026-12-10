import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMarketplaceHost, MarketplaceError } from './marketplace'
import { readLock, treeDigest } from './registry'
import { readPluginState } from './runner'
import type { TrustVerifier } from './trust'
import { TrustError } from './trust'

const tempDirs: string[] = []
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-marketplace-'))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const writeJson = (path: string, value: unknown): void => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2))
}

interface Catalog {
  readonly marketplaceDir: string
  readonly installRoot: string
  readonly pluginId: string
  readonly digest: string
}

/** One local catalog with one signed-looking release. */
const buildCatalog = ({ yanked = false }: { yanked?: boolean } = {}): Catalog => {
  const marketplaceDir = tempDir()
  const installRoot = tempDir()
  const pluginId = 'demo'
  const content = join(marketplaceDir, 'plugins', pluginId, '1.0.0')
  writeJson(join(content, 'manifest.json'), {
    id: pluginId,
    version: '1.0.0',
    name: 'Demo',
    risk: 'T1',
  })
  writeJson(join(content, 'widget.ui.json'), { elements: [] })
  const digest = treeDigest(content)
  writeJson(join(marketplaceDir, 'index.json'), {
    schemaVersion: 2,
    version: 1,
    generatedAt: '2026-11-15T12:00:00+00:00',
    publishers: { acme: { keyId: 'key-1', provenance: { kind: 'manual', value: 'test' } } },
    plugins: [
      {
        id: pluginId,
        name: 'Demo',
        publisher: 'acme',
        category: 'demo',
        tags: ['one'],
        latest: '1.0.0',
        risk: 'T1',
        class: 'declarative',
        releases: [
          {
            version: '1.0.0',
            sha256: digest,
            digest,
            signature: 'signature',
            source: 'local',
            changelog: 'First release',
            ...(yanked ? { yanked: true } : {}),
          },
        ],
      },
    ],
  })
  return { marketplaceDir, installRoot, pluginId, digest }
}

const acceptingTrust = (digest: string, check: () => void = () => {}): TrustVerifier => ({
  check,
  certFor: () => ({ publisherId: 'acme', keyId: 'key-1' }) as never,
  verifyRelease: () => ({ digest }) as never,
  verifyPin: () => {},
})

const expectMarketplaceCode = (run: () => unknown, code: string): void => {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(MarketplaceError)
    expect((error as MarketplaceError).code).toBe(code)
    return
  }
  throw new Error(`expected ${code}`)
}

describe('marketplace host', () => {
  it('has no catalog when the marketplace is not configured', () => {
    const host = createMarketplaceHost({ marketplaceDir: tempDir(), installRoot: tempDir() })
    expect(host.list()).toEqual([])
  })

  it('lists an entry, then reflects its install and enabled state', () => {
    const { marketplaceDir, installRoot, pluginId, digest } = buildCatalog()
    const host = createMarketplaceHost({
      marketplaceDir,
      installRoot,
      trust: acceptingTrust(digest),
    })
    expect(host.list()[0]).toMatchObject({
      id: pluginId,
      installed: false,
      enabled: false,
      summary: 'First release',
    })

    const installed = host.install(pluginId)
    expect(installed[0]).toMatchObject({ id: pluginId, installed: true, enabled: false })
    expect(readLock(installRoot, pluginId)?.version).toBe('1.0.0')

    const enabled = host.setEnabled(pluginId, true)
    expect(enabled[0]).toMatchObject({ installed: true, enabled: true })
    const disabled = host.setEnabled(pluginId, false)
    expect(disabled[0]).toMatchObject({ enabled: false })

    // Reinstalling is a fresh install: it starts disabled again.
    host.setEnabled(pluginId, true)
    expect(host.install(pluginId)[0]).toMatchObject({ installed: true, enabled: false })
  })

  it('refuses an unknown plugin and a broken catalog with a typed reason', () => {
    const { marketplaceDir, installRoot } = buildCatalog()
    const host = createMarketplaceHost({ marketplaceDir, installRoot })
    expectMarketplaceCode(() => host.install('missing'), 'marketplace:unavailable')

    writeFileSync(join(marketplaceDir, 'index.json'), '{not json')
    expectMarketplaceCode(() => host.list(), 'marketplace:unavailable')
  })

  it('refuses to install when no trust store is configured', () => {
    const { marketplaceDir, installRoot, pluginId } = buildCatalog()
    const host = createMarketplaceHost({ marketplaceDir, installRoot })
    expectMarketplaceCode(() => host.install(pluginId), 'plugin:untrusted')
    expect(readLock(installRoot, pluginId)).toBeUndefined()
  })

  it('refuses to enable a plugin trust or policy rejects, but always allows disable', () => {
    const { marketplaceDir, installRoot, pluginId, digest } = buildCatalog()
    createMarketplaceHost({
      marketplaceDir,
      installRoot,
      trust: acceptingTrust(digest),
    }).install(pluginId)
    const untrusted = createMarketplaceHost({
      marketplaceDir,
      installRoot,
      trust: acceptingTrust(digest, () => {
        throw new TrustError('trust:revoked', 'the release is revoked')
      }),
    })
    expectMarketplaceCode(() => untrusted.setEnabled(pluginId, true), 'plugin:ineligible')
    expect(untrusted.setEnabled(pluginId, false)[0]).toMatchObject({ enabled: false })
  })

  it('refuses a yanked release and leaves nothing installed', () => {
    const { marketplaceDir, installRoot, pluginId, digest } = buildCatalog({ yanked: true })
    const host = createMarketplaceHost({
      marketplaceDir,
      installRoot,
      trust: acceptingTrust(digest),
    })
    expectMarketplaceCode(() => host.install(pluginId), 'plugin:ineligible')
    expect(readLock(installRoot, pluginId)).toBeUndefined()
    expect(readPluginState(installRoot).plugins[pluginId]).toBeUndefined()
    expect(existsSync(join(installRoot, `${pluginId}-1.0.0`))).toBe(false)
    const [entry] = host.list()
    expect(entry).toMatchObject({ installed: false, eligible: false })
    expect(entry?.reasons.map((reason) => reason.code)).toEqual(['policy:yanked'])
  })

  it('keeps a quarantined plugin installed but refuses to enable it and shows why', () => {
    const { marketplaceDir, installRoot, pluginId, digest } = buildCatalog()
    const host = createMarketplaceHost({
      marketplaceDir,
      installRoot,
      trust: acceptingTrust(digest),
    })
    host.install(pluginId)
    host.setEnabled(pluginId, true)
    writeJson(join(marketplaceDir, 'governance.json'), {
      plugins: { [pluginId]: { quarantined: { version: '1.0.0', reason: 'security review' } } },
    })
    const [entry] = host.list()
    expect(entry).toMatchObject({ installed: true, enabled: false, eligible: false })
    expect(entry?.reasons.map((reason) => reason.code)).toContain('policy:quarantined')
    expectMarketplaceCode(() => host.setEnabled(pluginId, true), 'plugin:ineligible')
    expect(readLock(installRoot, pluginId)?.version).toBe('1.0.0')
  })

  it('blocks every install and enable while the kill switch is on, and restores after', () => {
    const { marketplaceDir, installRoot, pluginId, digest } = buildCatalog()
    const host = createMarketplaceHost({
      marketplaceDir,
      installRoot,
      trust: acceptingTrust(digest),
    })
    host.install(pluginId)
    host.setEnabled(pluginId, true)
    writeJson(join(marketplaceDir, 'kill-switch.json'), { plugins: ['*'] })
    expectMarketplaceCode(() => host.install(pluginId), 'plugin:ineligible')
    expectMarketplaceCode(() => host.setEnabled(pluginId, true), 'plugin:ineligible')
    expect(host.list()[0]).toMatchObject({ enabled: false, eligible: false })
    rmSync(join(marketplaceDir, 'kill-switch.json'))
    expect(host.setEnabled(pluginId, true)[0]).toMatchObject({ enabled: true, eligible: true })
  })

  it('does not block an installed release because a newer one is yanked', () => {
    const { marketplaceDir, installRoot, pluginId, digest } = buildCatalog()
    const host = createMarketplaceHost({
      marketplaceDir,
      installRoot,
      trust: acceptingTrust(digest),
    })
    host.install(pluginId)
    host.setEnabled(pluginId, true)
    const index = JSON.parse(readFileSync(join(marketplaceDir, 'index.json'), 'utf8'))
    index.plugins[0].latest = '1.1.0'
    index.plugins[0].releases.push({
      ...index.plugins[0].releases[0],
      version: '1.1.0',
      yanked: true,
    })
    writeJson(join(marketplaceDir, 'index.json'), index)
    const [entry] = host.list()
    expect(entry).toMatchObject({
      version: '1.0.0',
      installed: true,
      enabled: true,
      eligible: true,
    })
    expect(entry?.reasons).toEqual([])
  })

  it('restores the previous enabled state when a reinstall fails', () => {
    const { marketplaceDir, installRoot, pluginId, digest } = buildCatalog()
    createMarketplaceHost({ marketplaceDir, installRoot, trust: acceptingTrust(digest) }).install(
      pluginId,
    )
    createMarketplaceHost({
      marketplaceDir,
      installRoot,
      trust: acceptingTrust(digest),
    }).setEnabled(pluginId, true)
    const failing = createMarketplaceHost({
      marketplaceDir,
      installRoot,
      trust: acceptingTrust(digest, () => {
        throw new TrustError('trust:bad-signature', 'the corpus was tampered with')
      }),
    })
    expect(() => failing.install(pluginId)).toThrow(TrustError)
    expect(readPluginState(installRoot).plugins[pluginId]).toEqual({ enabled: true })
    expect(readLock(installRoot, pluginId)?.version).toBe('1.0.0')
  })

  it('refuses to enable a plugin that is not installed', () => {
    const { marketplaceDir, installRoot } = buildCatalog()
    const host = createMarketplaceHost({ marketplaceDir, installRoot })
    expectMarketplaceCode(() => host.setEnabled('demo', true), 'plugin:not-installed')
  })

  it('installs nothing when trust refuses the release', () => {
    const { marketplaceDir, installRoot, pluginId, digest } = buildCatalog()
    const host = createMarketplaceHost({
      marketplaceDir,
      installRoot,
      trust: acceptingTrust(digest, () => {
        throw new TrustError('trust:bad-signature', 'the corpus was tampered with')
      }),
    })
    expect(() => host.install(pluginId)).toThrow(TrustError)
    expect(readLock(installRoot, pluginId)).toBeUndefined()
    expect(readPluginState(installRoot).plugins[pluginId]).toBeUndefined()
    expect(host.list()[0]).toMatchObject({ installed: false, enabled: false })
  })
})
