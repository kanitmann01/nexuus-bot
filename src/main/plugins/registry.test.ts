import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  containedPath,
  installFromRegistry,
  loadIndex,
  RegistryError,
  readLock,
  resolvePin,
  treeDigest,
} from './registry'
import { TrustError } from './trust'

const tempDirs: string[] = []
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-registry-'))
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

const release = (version: string, sha256: string, extra: Record<string, unknown> = {}) => ({
  version,
  sha256,
  source: 'local',
  ...extra,
})

const plugin = (id: string, releases: unknown[], extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  publisher: 'acme',
  category: 'demo',
  tags: [],
  latest: '1.0.0',
  risk: 'T1',
  class: 'declarative',
  releases,
  ...extra,
})

const indexDocument = (plugins: unknown[], publishers?: unknown) => ({
  schemaVersion: 2,
  version: 1,
  generatedAt: '2026-11-15T12:00:00+00:00',
  ...(publishers === undefined ? {} : { publishers }),
  plugins,
})

const expectRegistryCode = (run: () => unknown, code: string): void => {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(RegistryError)
    expect((error as RegistryError).code.startsWith(code)).toBe(true)
    return
  }
  throw new Error(`expected ${code}`)
}

const makePluginDir = (
  root: string,
  id: string,
  version: string,
  files: Record<string, string>,
) => {
  const dir = join(root, 'plugins', id, version)
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  return dir
}

describe('loadIndex', () => {
  it('loads a v2 document with publishers and releases', () => {
    const index = loadIndex(
      JSON.stringify(
        indexDocument([plugin('demo', [release('1.0.0', 'a'.repeat(64))])], {
          acme: { keyId: 'key-1', provenance: { kind: 'manual', value: 'test' } },
        }),
      ),
    )
    expect(index.schemaVersion).toBe(2)
    expect(index.plugins[0]?.releaseFor('1.0.0')?.source).toBe('local')
    expect(index.publishers.get('acme')?.keyId).toBe('key-1')
    expect(index.plugin('demo')?.id).toBe('demo')
    expect(index.plugin('missing')).toBeUndefined()
  })

  it('wraps a v1 document as legacy v2', () => {
    const index = loadIndex(
      JSON.stringify({
        schemaVersion: 1,
        plugins: [plugin('demo', [release('1.0.0', 'a'.repeat(64))], { extra: 'tolerated' })],
      }),
    )
    expect(index.legacy).toBe(true)
    expect(index.plugins).toHaveLength(1)
  })

  it('names every malformed reason instead of throwing a stack trace', () => {
    expectRegistryCode(() => loadIndex('{not json'), 'index:invalid-json')
    expectRegistryCode(() => loadIndex('[]'), 'index:not-an-object')
    expectRegistryCode(() => loadIndex('{}'), 'index:schemaVersion-missing')
    expectRegistryCode(
      () => loadIndex(JSON.stringify({ schemaVersion: 3, plugins: [] })),
      'index:unsupported-schemaVersion',
    )
    expectRegistryCode(
      () => loadIndex(JSON.stringify({ schemaVersion: 2, plugins: {} })),
      'index:plugins-must-be-list',
    )
  })

  it('refuses an unsafe id and an unknown key', () => {
    const unsafe = indexDocument([plugin('../escape', [release('1.0.0', 'a'.repeat(64))])])
    expectRegistryCode(() => loadIndex(JSON.stringify(unsafe)), 'index:unsafe-id')
    const unknown = indexDocument([
      plugin('demo', [release('1.0.0', 'a'.repeat(64))], { extra: 1 }),
    ])
    expectRegistryCode(() => loadIndex(JSON.stringify(unknown)), 'index:unknown-key:extra')
  })

  it('refuses a local release that also claims a tag', () => {
    const bad = indexDocument([plugin('demo', [release('1.0.0', 'a'.repeat(64), { tag: 'v1' })])])
    expectRegistryCode(() => loadIndex(JSON.stringify(bad)), 'index:release-local-tag-present')
  })
})

describe('resolvePin', () => {
  const index = (yanked: boolean) =>
    loadIndex(
      JSON.stringify(
        indexDocument([plugin('demo', [release('1.0.0', 'a'.repeat(64), { yanked })])]),
      ),
    )

  it('resolves a known version and refuses an unknown one', () => {
    expect(resolvePin(index(false), 'demo', '1.0.0').release.version).toBe('1.0.0')
    expectRegistryCode(() => resolvePin(index(false), 'nope', '1.0.0'), 'install:unknown-plugin')
    expectRegistryCode(() => resolvePin(index(false), 'demo', '9.9.9'), 'install:unknown-version')
  })

  it('refuses a mismatched pin and a yanked release unless the pin names it', () => {
    expectRegistryCode(
      () => resolvePin(index(false), 'demo', '1.0.0', 'b'.repeat(64)),
      'install:hash-mismatch',
    )
    expectRegistryCode(() => resolvePin(index(true), 'demo', '1.0.0'), 'install:yanked')
    expect(resolvePin(index(true), 'demo', '1.0.0', 'a'.repeat(64)).release.version).toBe('1.0.0')
  })

  it('refuses an unsafe id before looking anything up', () => {
    expectRegistryCode(() => resolvePin(index(false), '../demo', '1.0.0'), 'install:unsafe-name')
  })
})

describe('treeDigest', () => {
  it('hashes sorted posix paths and bytes, independent of creation order', () => {
    const first = tempDir()
    writeFileSync(join(first, 'b.txt'), 'b')
    writeFileSync(join(first, 'a.txt'), 'a')
    mkdirSync(join(first, 'nested'))
    writeFileSync(join(first, 'nested', 'c.txt'), 'c')
    const second = tempDir()
    mkdirSync(join(second, 'nested'))
    writeFileSync(join(second, 'nested', 'c.txt'), 'c')
    writeFileSync(join(second, 'a.txt'), 'a')
    writeFileSync(join(second, 'b.txt'), 'b')
    expect(treeDigest(first)).toBe(treeDigest(second))
    writeFileSync(join(second, 'b.txt'), 'changed')
    expect(treeDigest(first)).not.toBe(treeDigest(second))
  })
})

describe('installFromRegistry', () => {
  const buildRegistry = (
    files: Record<string, string> = {
      'manifest.json': '{"id":"demo","version":"1.0.0"}',
      'widget.ui.json': '{"elements":[]}',
    },
  ) => {
    const registry = tempDir()
    const pluginDir = makePluginDir(registry, 'demo', '1.0.0', files)
    const digest = treeDigest(pluginDir)
    writeJson(
      join(registry, 'index.json'),
      indexDocument([plugin('demo', [release('1.0.0', digest)])]),
    )
    return { registry, digest, destination: tempDir() }
  }

  it('installs a pinned local release and writes the lockfile', () => {
    const { registry, digest, destination } = buildRegistry()
    const record = installFromRegistry({
      registryRoot: registry,
      pluginId: 'demo',
      version: '1.0.0',
      destination,
    })
    expect(record.sha256).toBe(digest)
    expect(readFileSync(join(record.path, 'manifest.json'), 'utf8')).toContain('"demo"')
    expect(readLock(destination, 'demo')?.version).toBe('1.0.0')
    expect(readLock(destination, 'demo')?.history['1.0.0']).toBe(digest)
  })

  it('refuses a tree whose digest changed and installs nothing', () => {
    const { registry, destination } = buildRegistry()
    writeFileSync(
      join(registry, 'plugins', 'demo', '1.0.0', 'manifest.json'),
      '{"id":"demo","version":"1.0.0","x":1}',
    )
    expectRegistryCode(
      () =>
        installFromRegistry({
          registryRoot: registry,
          pluginId: 'demo',
          version: '1.0.0',
          destination,
        }),
      'install:hash-mismatch',
    )
    expect(readLock(destination, 'demo')).toBeUndefined()
  })

  it('refuses an unsigned release when a trust verifier is supplied', () => {
    const { registry, destination } = buildRegistry()
    const trust = {
      check: () => undefined,
      certFor: () => ({ publisherId: 'acme', keyId: 'key-1' }),
      verifyRelease: () => {
        throw new TrustError('trust:unsigned', 'no statement')
      },
      verifyPin: () => undefined,
    } as unknown as import('./trust').TrustVerifier
    expect(() =>
      installFromRegistry({
        registryRoot: registry,
        pluginId: 'demo',
        version: '1.0.0',
        destination,
        trust,
      }),
    ).toThrow(TrustError)
  })

  it('refuses to install when the trust store is no longer current', () => {
    const { registry, destination } = buildRegistry()
    const trust = {
      check: () => {
        throw new TrustError('trust:revoked', 'revoked after startup')
      },
      certFor: () => ({ publisherId: 'acme', keyId: 'key-1' }),
      verifyRelease: () => ({ digest: 'a'.repeat(64) }),
      verifyPin: () => undefined,
    } as unknown as import('./trust').TrustVerifier
    expect(() =>
      installFromRegistry({
        registryRoot: registry,
        pluginId: 'demo',
        version: '1.0.0',
        destination,
        trust,
      }),
    ).toThrow(TrustError)
    expect(readLock(destination, 'demo')).toBeUndefined()
  })

  it('refuses a manifest that names another plugin', () => {
    const { registry, destination } = buildRegistry({
      'manifest.json': '{"id":"other","version":"1.0.0"}',
    })
    expectRegistryCode(
      () =>
        installFromRegistry({
          registryRoot: registry,
          pluginId: 'demo',
          version: '1.0.0',
          destination,
        }),
      'install:validator-failed',
    )
  })

  it('installs a flat local release only when its manifest names the version', () => {
    const registry = tempDir()
    const flat = join(registry, 'plugins', 'demo')
    mkdirSync(flat, { recursive: true })
    writeFileSync(join(flat, 'manifest.json'), '{"id":"demo","version":"1.0.0"}')
    const digest = treeDigest(flat)
    writeJson(
      join(registry, 'index.json'),
      indexDocument([plugin('demo', [release('1.0.0', digest)])]),
    )
    const destination = tempDir()
    expect(
      installFromRegistry({
        registryRoot: registry,
        pluginId: 'demo',
        version: '1.0.0',
        destination,
      }).version,
    ).toBe('1.0.0')
    expectRegistryCode(
      () =>
        installFromRegistry({
          registryRoot: registry,
          pluginId: 'demo',
          version: '2.0.0',
          destination,
        }),
      'install:unknown-version',
    )
  })
})

describe('containment', () => {
  it('drops lock entries whose names or digest are not safe', () => {
    const destination = tempDir()
    const sha = 'a'.repeat(64)
    writeJson(join(destination, 'lock.json'), {
      plugins: {
        demo: { version: '1.0.0', sha256: sha, history: { '0.9.0': sha } },
        '../escape': { version: '1.0.0', sha256: sha },
        other: { version: '../../x', sha256: sha },
        shortsha: { version: '1.0.0', sha256: 'abc' },
      },
    })
    expect(readLock(destination, 'demo')).toMatchObject({ version: '1.0.0', sha256: sha })
    expect(readLock(destination, '../escape')).toBeUndefined()
    expect(readLock(destination, 'other')).toBeUndefined()
    expect(readLock(destination, 'shortsha')).toBeUndefined()
  })

  it('refuses a path that leaves the root, lexically or through a symlink', () => {
    const root = tempDir()
    const outside = tempDir()
    symlinkSync(
      outside,
      join(root, 'demo-1.0.0'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    expectRegistryCode(() => containedPath(root, 'demo-../../../x'), 'install:unsafe-name')
    expectRegistryCode(() => containedPath(root, 'demo-1.0.0'), 'install:unsafe-name')
    expect(containedPath(root, 'inside-1.0.0')).toContain('inside-1.0.0')
  })
})
