import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { compareCodePoints } from '../../shared/canonical-json'
import { isSafePluginName } from '../../shared/plugins'
import { TrustError, type TrustVerifier } from './trust'

/**
 * The plugin registry index and pinned installation, ported from the Python
 * oracle (`nexuusbot/registry`).
 *
 * Loading is total: any schema problem raises RegistryError with a named
 * reason instead of a stack trace, because the index is what CI and every
 * client consume. Ids, versions and tags become directories and git pathspecs,
 * so they are validated as safe path fragments in both the index and the
 * install path (defence in depth, never a reliance on the caller).
 */

export class RegistryError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'RegistryError'
    this.code = code
  }
}

const PROVENANCE_KINDS = ['dns', 'github', 'manual']

const safeName = (value: string, what: string): string => {
  const shown = value.slice(0, 40)
  if (!isSafePluginName(value)) {
    throw new RegistryError(`index:unsafe-${what}`, `unsafe ${what}: ${shown}`)
  }
  return value
}

export interface PublisherInfo {
  readonly keyId: string
  readonly provenance: { readonly kind: string; readonly value: string }
}

export interface RegistryRelease {
  readonly version: string
  readonly sha256: string
  readonly tag: string
  readonly yanked: boolean
  /** `tag` is extracted from git at the pinned tag; `local` is the registry's own dir. */
  readonly source: 'tag' | 'local'
  readonly digest: string
  readonly signature: string
  readonly changelog: string
  readonly minHost: string
}

export interface RegistryPlugin {
  readonly id: string
  readonly publisher: string
  readonly latest: string
  readonly risk: string
  readonly pluginClass: string
  readonly releases: readonly RegistryRelease[]
  readonly dependencies: Readonly<Record<string, string>>
  readonly name: string
  readonly category: string
  readonly tags: readonly string[]
  releaseFor(version: string): RegistryRelease | undefined
}

export interface RegistryIndex {
  readonly schemaVersion: 2
  readonly plugins: readonly RegistryPlugin[]
  readonly version: number
  readonly generatedAt: string
  readonly publishers: ReadonlyMap<string, PublisherInfo>
  readonly legacy: boolean
  plugin(id: string): RegistryPlugin | undefined
}

type Json = Record<string, unknown>

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const require = (condition: boolean, reason: string): void => {
  if (!condition) throw new RegistryError(reason, reason)
}

const rejectUnknown = (value: Json, allowed: readonly string[]): void => {
  const unknown = Object.keys(value)
    .filter((key) => !allowed.includes(key))
    .sort()[0]
  if (unknown !== undefined) {
    throw new RegistryError(`index:unknown-key:${unknown}`, `unknown key ${unknown}`)
  }
}

const parseRelease = (release: unknown, legacy: boolean): RegistryRelease => {
  require(isRecord(release), 'index:release-not-an-object')
  const entry = release as Json
  if (!legacy) {
    rejectUnknown(entry, [
      'version',
      'sha256',
      'digest',
      'signature',
      'tag',
      'changelog',
      'minHost',
      'yanked',
      'source',
    ])
  }
  for (const key of ['version', 'sha256']) {
    require(key in entry, `index:release-${key}-missing`)
  }
  const sourceText = String(entry.source ?? 'tag')
  require(sourceText === 'tag' || sourceText === 'local', 'index:release-source-invalid')
  const source: 'tag' | 'local' = sourceText === 'local' ? 'local' : 'tag'
  let tag = ''
  if (source === 'local') {
    require(!('tag' in entry), 'index:release-local-tag-present')
  } else {
    require('tag' in entry, 'index:release-tag-missing')
    tag = safeName(String(entry.tag), 'tag')
  }
  return {
    version: safeName(String(entry.version), 'version'),
    sha256: String(entry.sha256),
    tag,
    yanked: Boolean(entry.yanked ?? false),
    source,
    digest: String(entry.digest ?? ''),
    signature: String(entry.signature ?? ''),
    changelog: String(entry.changelog ?? ''),
    minHost: String(entry.minHost ?? ''),
  }
}

const parsePlugin = (entry: unknown, legacy: boolean): RegistryPlugin => {
  require(isRecord(entry), 'index:plugin-not-an-object')
  const plugin = entry as Json
  if (!legacy) {
    rejectUnknown(plugin, [
      'id',
      'name',
      'publisher',
      'category',
      'tags',
      'latest',
      'risk',
      'class',
      'releases',
      'dependencies',
    ])
  }
  for (const key of ['id', 'publisher', 'latest', 'risk', 'class', 'releases']) {
    require(key in plugin, `index:plugin-${key}-missing`)
  }
  require(Array.isArray(plugin.releases), 'index:plugin-releases-must-be-list')
  const releases = (plugin.releases as unknown[]).map((item) => parseRelease(item, legacy))
  const rawTags = plugin.tags ?? []
  require(Array.isArray(rawTags), 'index:plugin-tags-invalid')
  const rawDependencies = plugin.dependencies ?? {}
  let dependencies: Record<string, string>
  if (isRecord(rawDependencies)) {
    dependencies = Object.fromEntries(
      Object.entries(rawDependencies).map(([key, value]) => [key, String(value)]),
    )
  } else if (Array.isArray(rawDependencies)) {
    dependencies = Object.fromEntries(rawDependencies.map((item) => [String(item), String(item)]))
  } else {
    throw new RegistryError('index:plugin-dependencies-invalid', 'dependencies are invalid')
  }
  const parsed: RegistryPlugin = {
    id: safeName(String(plugin.id), 'id'),
    publisher: String(plugin.publisher),
    latest: safeName(String(plugin.latest), 'version'),
    risk: String(plugin.risk),
    pluginClass: String(plugin.class),
    releases,
    dependencies,
    name: String(plugin.name ?? ''),
    category: String(plugin.category ?? ''),
    tags: (rawTags as unknown[]).map(String),
    releaseFor: (version: string) => releases.find((release) => release.version === version),
  }
  return parsed
}

const parsePublishers = (value: unknown): ReadonlyMap<string, PublisherInfo> => {
  if (value === undefined || value === null) return new Map()
  require(isRecord(value), 'index:publishers-must-be-object')
  const publishers = new Map<string, PublisherInfo>()
  for (const [publisherId, entry] of Object.entries(value as Json)) {
    safeName(publisherId, 'publisher')
    require(isRecord(entry), 'index:publisher-not-an-object')
    rejectUnknown(entry as Json, ['keyId', 'provenance'])
    require('keyId' in (entry as Json), 'index:publisher-keyId-missing')
    const provenance = (entry as Json).provenance ?? {}
    require(isRecord(provenance), 'index:publisher-provenance-invalid')
    rejectUnknown(provenance as Json, ['kind', 'value'])
    const kind = String((provenance as Json).kind ?? '')
    require(PROVENANCE_KINDS.includes(kind), 'index:publisher-provenance-kind')
    const provenanceValue = String((provenance as Json).value ?? '')
    require(Boolean(provenanceValue), 'index:publisher-provenance-value')
    publishers.set(publisherId, {
      keyId: String((entry as Json).keyId),
      provenance: { kind, value: provenanceValue },
    })
  }
  return publishers
}

/** Parse and validate an index document. Total: named reasons only. */
export const loadIndex = (raw: string | Buffer): RegistryIndex => {
  let document: unknown
  try {
    document = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : raw)
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'invalid JSON'
    throw new RegistryError(`index:invalid-json:${detail}`, detail)
  }
  require(isRecord(document), 'index:not-an-object')
  const index = document as Json
  require('schemaVersion' in index, 'index:schemaVersion-missing')
  const schemaVersion = index.schemaVersion
  require(schemaVersion === 1 || schemaVersion === 2, 'index:unsupported-schemaVersion')
  require(Array.isArray(index.plugins), 'index:plugins-must-be-list')
  const rawPlugins = index.plugins as unknown[]

  if (schemaVersion === 1) {
    const plugins = rawPlugins.map((entry) => parsePlugin(entry, true))
    return {
      schemaVersion: 2,
      plugins,
      version: 0,
      generatedAt: '',
      publishers: new Map(),
      legacy: true,
      plugin: (id: string) => plugins.find((plugin) => plugin.id === id),
    }
  }

  rejectUnknown(index, ['schemaVersion', 'version', 'generatedAt', 'publishers', 'plugins'])
  const version = typeof index.version === 'number' ? index.version : 0
  require(Number.isInteger(version) && version >= 0, 'index:version-invalid')
  require(typeof (index.generatedAt ?? '') === 'string', 'index:generatedAt-invalid')
  const publishers = parsePublishers(index.publishers)
  const plugins = rawPlugins.map((entry) => parsePlugin(entry, false))
  return {
    schemaVersion: 2,
    plugins,
    version,
    generatedAt: String(index.generatedAt ?? ''),
    publishers,
    legacy: false,
    plugin: (id: string) => plugins.find((plugin) => plugin.id === id),
  }
}

/**
 * Resolve a client pin against the index.
 *
 * Old pins keep resolving: releases are append-only history, and a pinned
 * sha256 resolves even when the release is yanked, because the client already
 * has it.
 */
export const resolvePin = (
  index: RegistryIndex,
  pluginId: string,
  version: string,
  sha256?: string,
): { readonly entry: RegistryPlugin; readonly release: RegistryRelease } => {
  requireSafeInstallName(pluginId, 'plugin id')
  requireSafeInstallName(version, 'version')
  const entry = index.plugin(pluginId)
  if (entry === undefined) {
    throw new RegistryError('install:unknown-plugin', `no plugin ${pluginId}`)
  }
  const release = entry.releaseFor(version)
  if (release === undefined) {
    throw new RegistryError('install:unknown-version', `${pluginId} has no release ${version}`)
  }
  if (sha256 !== undefined && release.sha256 !== sha256) {
    throw new RegistryError(
      'install:hash-mismatch',
      `pin ${sha256.slice(0, 12)} does not match release ${release.sha256.slice(0, 12)}`,
    )
  }
  if (release.yanked && release.sha256 !== sha256) {
    throw new RegistryError('install:yanked', `${pluginId} ${version} is yanked`)
  }
  return { entry, release }
}

const requireSafeInstallName = (value: string, what: string): void => {
  const shown = value.slice(0, 40)
  if (!isSafePluginName(value)) {
    throw new RegistryError('install:unsafe-name', `${what} is not a safe name: ${shown}`)
  }
}

/** A path with symlinks resolved when it exists, and merely resolved when it does not. */
const realOrResolved = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

/**
 * Resolve `parts` under `root` and refuse anything that escapes it.
 *
 * `join` collapses `..`, so a name like `demo-../../x` silently leaves the
 * root. Both the lexical path and its realpath (a symlinked directory inside
 * the root can point outside it) must stay inside, and the caller gets the
 * realpath back so it operates on the same file it checked.
 */
export const containedPath = (root: string, ...parts: string[]): string => {
  const base = realOrResolved(root)
  const target = resolve(base, ...parts)
  for (const candidate of [target, realOrResolved(target)]) {
    const rel = relative(base, candidate)
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) continue
    throw new RegistryError(
      'install:unsafe-name',
      `path escapes the install root: ${parts.join('/').slice(0, 40)}`,
    )
  }
  return realOrResolved(target)
}

/** sha256 over sorted posix relpaths and file bytes: the release pin. */
export const treeDigest = (directory: string): string => {
  const hash = createHash('sha256')
  const files: string[] = []
  const walk = (current: string): void => {
    for (const name of readdirSync(current)) {
      const full = join(current, name)
      if (statSync(full).isDirectory()) walk(full)
      else files.push(full)
    }
  }
  walk(directory)
  files.sort((left, right) =>
    compareCodePoints(
      relative(directory, left).split(sep).join('/'),
      relative(directory, right).split(sep).join('/'),
    ),
  )
  for (const file of files) {
    const rel = relative(directory, file).split(sep).join('/')
    hash.update(`${rel}\n`, 'utf8')
    hash.update(readFileSync(file))
  }
  return hash.digest('hex')
}

const copyTree = (source: string, destination: string): void => {
  mkdirSync(destination, { recursive: true })
  for (const name of readdirSync(source)) {
    const from = join(source, name)
    const to = join(destination, name)
    if (statSync(from).isDirectory()) copyTree(from, to)
    else {
      mkdirSync(dirname(to), { recursive: true })
      copyFileSync(from, to)
    }
  }
}

/** The working-tree directory holding one local release, or null. */
const localReleaseSource = (
  registryRoot: string,
  pluginId: string,
  version: string,
): string | null => {
  const versioned = join(registryRoot, 'plugins', pluginId, version)
  if (existsSync(versioned) && statSync(versioned).isDirectory()) return versioned
  const flat = join(registryRoot, 'plugins', pluginId)
  const manifest = join(flat, 'manifest.json')
  if (!existsSync(manifest)) return null
  try {
    const declared = (JSON.parse(readFileSync(manifest, 'utf8')) as Json).version
    return declared === version ? flat : null
  } catch {
    return null
  }
}

/**
 * Extract `plugins/<id>` at a git tag into a destination directory.
 *
 * `git archive` would need a tar reader (a new dependency), so the tree is
 * listed and each blob is written out with git itself. Paths come from git and
 * are re-checked: nothing may escape the destination.
 */
const archiveTag = (
  registryRoot: string,
  tag: string,
  pluginPrefix: string,
  destination: string,
): void => {
  let listing: string
  try {
    listing = execFileSync(
      'git',
      ['-C', registryRoot, 'ls-tree', '-r', '--name-only', tag, '--', pluginPrefix],
      {
        encoding: 'utf8',
      },
    )
  } catch {
    throw new RegistryError('install:tag-missing', `tag ${tag} is not readable in the registry`)
  }
  const files = listing.split(/\r?\n/).filter(Boolean)
  if (files.length === 0) {
    throw new RegistryError('install:tag-missing', `tag ${tag} has no ${pluginPrefix}`)
  }
  mkdirSync(destination, { recursive: true })
  for (const file of files) {
    const target = resolve(destination, relative(pluginPrefix, file))
    if (!target.startsWith(resolve(destination) + sep)) {
      throw new RegistryError('install:unsafe-archive-member', file)
    }
    const bytes = execFileSync('git', ['-C', registryRoot, 'show', `${tag}:${file}`])
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, bytes)
  }
}

/** Read one installed plugin's manifest, refusing a missing or mismatched identity. */
export const readManifest = (directory: string): Json => {
  let manifest: unknown
  try {
    manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'))
  } catch {
    throw new RegistryError('install:manifest-unreadable', 'manifest.json is missing or invalid')
  }
  if (!isRecord(manifest)) {
    throw new RegistryError('install:manifest-unreadable', 'manifest.json must be an object')
  }
  return manifest
}

const validateStaged = (staged: string, pluginId: string, version: string): void => {
  const manifest = readManifest(staged)
  if (manifest.id !== pluginId || manifest.version !== version) {
    throw new RegistryError(
      'install:validator-failed',
      `manifest names ${String(manifest.id)}@${String(manifest.version)}, not ${pluginId}@${version}`,
    )
  }
}

const verifyAgainstTrust = (
  index: RegistryIndex,
  entry: RegistryPlugin,
  release: RegistryRelease,
  trust: TrustVerifier,
  now?: number | string | Date,
): void => {
  const publisherInfo = index.publishers.get(entry.publisher)
  if (!index.legacy && publisherInfo === undefined) {
    throw new TrustError(
      'trust:unknown-publisher',
      `index has no publisher key for ${entry.publisher}`,
    )
  }
  const cert = trust.certFor(entry.publisher, publisherInfo?.keyId, now)
  if (!index.legacy) {
    if (!release.signature) {
      throw new TrustError(
        'trust:unsigned',
        `release ${entry.id}@${release.version} has no signature`,
      )
    }
    if (!release.digest) {
      throw new TrustError(
        'trust:bad-signature',
        `release ${entry.id}@${release.version} has no digest`,
      )
    }
    if (release.digest !== release.sha256) {
      throw new TrustError('trust:bad-signature', 'release digest does not match sha256')
    }
    trust.verifyPin(entry.id, release.version, release.digest, release.signature, cert, now)
  }
  const statement = trust.verifyRelease(entry.id, release.version, cert, now)
  if (statement.digest !== release.sha256) {
    throw new TrustError('trust:bad-signature', 'release statement digest does not match sha256')
  }
}

export interface InstallRequest {
  readonly registryRoot: string
  readonly pluginId: string
  readonly version: string
  readonly destination: string
  readonly sha256?: string
  readonly trust?: TrustVerifier
  readonly now?: number | string | Date
}

export interface InstallRecord {
  readonly ok: true
  readonly plugin: string
  readonly version: string
  readonly sha256: string
  readonly path: string
}

/**
 * Install one pinned release.
 *
 * Order is the contract: resolve the pin, stage the content, verify the tree
 * digest, verify trust (fail closed when a store is supplied), validate the
 * manifest, and only then touch the installed directory.
 */
export const installFromRegistry = (request: InstallRequest): InstallRecord => {
  requireSafeInstallName(request.pluginId, 'plugin id')
  requireSafeInstallName(request.version, 'version')
  const indexPath = join(request.registryRoot, 'index.json')
  let rawIndex: string
  try {
    rawIndex = readFileSync(indexPath, 'utf8')
  } catch (error) {
    throw new RegistryError(
      'install:index-unreadable',
      error instanceof Error ? error.message : 'index.json is unreadable',
    )
  }
  const index = loadIndex(rawIndex)
  const { entry, release } = resolvePin(index, request.pluginId, request.version, request.sha256)

  const installed = join(request.destination, `${request.pluginId}-${request.version}`)
  mkdirSync(dirname(installed), { recursive: true })
  const staging = join(
    request.destination,
    `.staging-${request.pluginId}-${request.version}-${process.pid}`,
  )
  rmSync(staging, { recursive: true, force: true })
  try {
    const prefix = `plugins/${request.pluginId}`
    if (release.source === 'local') {
      const source = localReleaseSource(request.registryRoot, request.pluginId, release.version)
      if (source === null) {
        throw new RegistryError(
          'install:local-plugin-missing',
          `${request.pluginId} ${release.version} is not present in the registry plugins folder`,
        )
      }
      copyTree(source, staging)
    } else {
      archiveTag(request.registryRoot, release.tag, prefix, staging)
    }
    const actual = treeDigest(staging)
    if (actual !== release.sha256) {
      throw new RegistryError(
        'install:hash-mismatch',
        `content sha256 ${actual.slice(0, 12)} does not match the pinned ${release.sha256.slice(0, 12)}`,
      )
    }
    if (request.trust !== undefined) {
      // The store outlives the process start: prove it is still current before
      // its certificate or release statement is believed.
      request.trust.check(request.now)
      verifyAgainstTrust(index, entry, release, request.trust, request.now)
    }
    validateStaged(staging, request.pluginId, request.version)
    rmSync(installed, { recursive: true, force: true })
    copyTree(staging, installed)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  writeLock(request.destination, request.pluginId, request.version, release.sha256, {
    publisher: entry.publisher,
    category: entry.category,
  })
  return {
    ok: true,
    plugin: request.pluginId,
    version: request.version,
    sha256: release.sha256,
    path: installed,
  }
}

// -- the client lockfile: the installed pointer -----------------------------

const LOCK_NAME = 'lock.json'

export interface LockEntry {
  version: string
  sha256: string
  publisher?: string
  category?: string
  history: Record<string, string>
}

interface LockFile {
  plugins: Record<string, LockEntry>
}

const SHA256_HEX = /^[0-9a-fA-F]{64}$/

/**
 * Read the lockfile, keeping only well-formed entries.
 *
 * Ids and versions become directory names and a sha256 becomes the digest
 * proof, so a hand-edited or corrupted lock must never carry a value the
 * runner would join into a path or compare against.
 */
const readLockFile = (destination: string): LockFile => {
  const path = join(destination, LOCK_NAME)
  if (!existsSync(path)) return { plugins: {} }
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!isRecord(parsed) || !isRecord(parsed.plugins)) return { plugins: {} }
    const plugins: Record<string, LockEntry> = {}
    for (const [id, raw] of Object.entries(parsed.plugins)) {
      if (!isSafePluginName(id) || !isRecord(raw)) continue
      if (
        !isSafePluginName(raw.version) ||
        typeof raw.sha256 !== 'string' ||
        !SHA256_HEX.test(raw.sha256)
      ) {
        continue
      }
      const history: Record<string, string> = {}
      if (isRecord(raw.history)) {
        for (const [version, sha] of Object.entries(raw.history)) {
          if (isSafePluginName(version) && typeof sha === 'string' && SHA256_HEX.test(sha)) {
            history[version] = sha
          }
        }
      }
      plugins[id] = {
        version: raw.version,
        sha256: raw.sha256,
        history,
        ...(typeof raw.publisher === 'string' ? { publisher: raw.publisher } : {}),
        ...(typeof raw.category === 'string' ? { category: raw.category } : {}),
      }
    }
    return { plugins }
  } catch {
    return { plugins: {} }
  }
}

export const writeLock = (
  destination: string,
  pluginId: string,
  version: string,
  sha256: string,
  extra: { publisher?: string; category?: string } = {},
): LockEntry => {
  requireSafeInstallName(pluginId, 'plugin id')
  requireSafeInstallName(version, 'version')
  const lock = readLockFile(destination)
  const existing = lock.plugins[pluginId]
  const publisher = extra.publisher ?? existing?.publisher
  const category = extra.category ?? existing?.category
  const entry: LockEntry = {
    version,
    sha256,
    history: { ...(existing?.history ?? {}), [version]: sha256 },
    ...(publisher === undefined ? {} : { publisher }),
    ...(category === undefined ? {} : { category }),
  }
  const next: LockFile = { plugins: { ...lock.plugins, [pluginId]: entry } }
  mkdirSync(destination, { recursive: true })
  writeFileSync(join(destination, LOCK_NAME), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return entry
}

export const readLock = (destination: string, pluginId: string): LockEntry | undefined =>
  readLockFile(destination).plugins[pluginId]

/** Every installed entry, validated: the lockfile is on-disk input, not a trusted source. */
export const installedPlugins = (destination: string): Readonly<Record<string, LockEntry>> =>
  readLockFile(destination).plugins
