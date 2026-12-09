import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PluginRunResult, PluginSourceStatus, PluginSummary } from '../../shared/plugins'
import {
  applyGovernance,
  type CatalogEntry,
  evaluate,
  loadEffectivePolicy,
  loadGovernance,
  type PluginPolicy,
} from './eligibility'
import { readLock, readManifest, treeDigest } from './registry'
import { renderElements } from './render'
import { readSource } from './sources'
import { TrustError, type TrustVerifier } from './trust'

/**
 * The plugin runner: load one installed release from the registry, prove it is
 * the pinned and trusted content, apply the policy and governance overlays, run
 * its declarative data source, and return the rendered card.
 *
 * The order is the security contract. Nothing is executed before the tree
 * digest, the trust decision and the eligibility decision have all passed, so a
 * bad or missing signature can never reach a source read.
 */

export type PluginRunErrorCode =
  | 'PLUGIN_NOT_INSTALLED'
  | 'PLUGIN_TAMPERED'
  | 'PLUGIN_UNTRUSTED'
  | 'PLUGIN_INELIGIBLE'
  | 'PLUGIN_RUN_FAILED'

export class PluginRunError extends Error {
  readonly code: PluginRunErrorCode
  readonly reasons: readonly { code: string; message: string }[]

  constructor(
    code: PluginRunErrorCode,
    message: string,
    reasons: readonly { code: string; message: string }[] = [],
  ) {
    super(message)
    this.name = 'PluginRunError'
    this.code = code
    this.reasons = reasons
  }
}

export interface PluginStateEntry {
  readonly enabled: boolean
}

export interface PluginState {
  readonly plugins: Readonly<Record<string, PluginStateEntry>>
}

const STATE_FILE = 'plugin-state.json'

export const readPluginState = (installRoot: string): PluginState => {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(installRoot, STATE_FILE), 'utf8'))
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
      const plugins = (raw as { plugins?: unknown }).plugins
      if (plugins !== null && typeof plugins === 'object' && !Array.isArray(plugins)) {
        const entries: Record<string, PluginStateEntry> = {}
        for (const [id, value] of Object.entries(plugins as Record<string, unknown>)) {
          if (value !== null && typeof value === 'object') {
            entries[id] = { enabled: (value as { enabled?: unknown }).enabled !== false }
          }
        }
        return { plugins: entries }
      }
    }
  } catch {
    // A missing or broken state file means the default: installed is enabled.
  }
  return { plugins: {} }
}

export const setPluginEnabled = (
  installRoot: string,
  pluginId: string,
  enabled: boolean,
): PluginState => {
  const current = readPluginState(installRoot)
  const next: PluginState = {
    plugins: { ...current.plugins, [pluginId]: { enabled } },
  }
  mkdirSync(installRoot, { recursive: true })
  writeFileSync(join(installRoot, STATE_FILE), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return next
}

const isEnabled = (state: PluginState, pluginId: string): boolean =>
  state.plugins[pluginId]?.enabled !== false

const stringList = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

type Manifest = Record<string, unknown>

const widgetOf = (manifest: Manifest): Record<string, unknown> | undefined => {
  const contributes = manifest.contributes
  if (contributes === null || typeof contributes !== 'object') return undefined
  const widgets = (contributes as Record<string, unknown>).widgets
  if (!Array.isArray(widgets)) return undefined
  const first = widgets[0]
  return first !== null && typeof first === 'object' && !Array.isArray(first)
    ? (first as Record<string, unknown>)
    : undefined
}

const readUiSchema = (versionDir: string, render: unknown): Record<string, unknown> | null => {
  if (render === null || typeof render !== 'object') return null
  const descriptor = render as Record<string, unknown>
  if (descriptor.type !== 'ui-schema') return null
  const name = String(descriptor.file ?? '')
  if (!name.endsWith('.json') || name.includes('..')) return null
  try {
    const document: unknown = JSON.parse(
      readFileSync(join(versionDir, name), 'utf8').replace(/^\uFEFF/, ''),
    )
    return document !== null && typeof document === 'object' && !Array.isArray(document)
      ? (document as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

const catalogEntry = (
  manifest: Manifest,
  lockVersion: string,
  source: string,
  trustSupplied: boolean,
  riskTier: string,
  marketplaceDir: string | null,
): CatalogEntry => {
  const entry: CatalogEntry = {
    id: String(manifest.id ?? ''),
    version: lockVersion,
    source,
    publisher: String(manifest.publisher ?? ''),
    category: String(manifest.category ?? ''),
    riskTier,
    signature: { status: trustSupplied ? 'signed' : 'unsigned' },
    platforms: stringList(manifest.platforms),
  }
  return applyGovernance(entry, loadGovernance(marketplaceDir))
}

export interface RunPluginRequest {
  readonly installRoot: string
  readonly pluginId: string
  readonly workspaceDir: string
  readonly policy?: PluginPolicy
  readonly marketplaceDir?: string | null
  readonly now?: number
  readonly trust?: TrustVerifier
  /** The catalog source this install came from; bundled unless stated. */
  readonly source?: string
  /** Catalog risk tier, when a marketplace index is available. */
  readonly riskTier?: string
}

export interface RunPluginDeps {
  readonly now?: () => number
}

const resolveInstalled = (
  installRoot: string,
  pluginId: string,
): { version: string; versionDir: string; sha256: string } => {
  const lock = readLock(installRoot, pluginId)
  if (lock === undefined) {
    throw new PluginRunError('PLUGIN_NOT_INSTALLED', `Plugin ${pluginId} is not installed.`)
  }
  const versionDir = join(installRoot, `${pluginId}-${lock.version}`)
  if (!existsSync(versionDir)) {
    throw new PluginRunError(
      'PLUGIN_NOT_INSTALLED',
      `Plugin ${pluginId} ${lock.version} is not on disk.`,
    )
  }
  return { version: lock.version, versionDir, sha256: lock.sha256 }
}

/**
 * Run one installed plugin and return its card.
 *
 * Every refusal is a PluginRunError with a stable code; a source that reads
 * nothing real is not an error but a blank card that says why.
 */
export const runPlugin = (request: RunPluginRequest, deps: RunPluginDeps = {}): PluginRunResult => {
  const now = request.now ?? deps.now?.() ?? Date.now()
  const { version, versionDir, sha256 } = resolveInstalled(request.installRoot, request.pluginId)
  const manifest = readManifest(versionDir)
  if (manifest.id !== request.pluginId || manifest.version !== version) {
    throw new PluginRunError(
      'PLUGIN_TAMPERED',
      `Plugin ${request.pluginId} ${version} does not match its manifest.`,
    )
  }

  if (treeDigest(versionDir) !== sha256) {
    throw new PluginRunError(
      'PLUGIN_TAMPERED',
      `Plugin ${request.pluginId} ${version} does not match its installed digest.`,
    )
  }

  if (request.trust !== undefined) {
    try {
      const cert = request.trust.certFor(String(manifest.publisher ?? ''), undefined, now)
      request.trust.verifyRelease(request.pluginId, version, cert, now)
    } catch (error) {
      if (error instanceof TrustError) {
        throw new PluginRunError(
          'PLUGIN_UNTRUSTED',
          `Plugin ${request.pluginId} ${version} is not trusted (${error.code}).`,
        )
      }
      throw error
    }
  }

  const policy = request.policy ?? loadEffectivePolicy(request.marketplaceDir ?? null).policy
  const state = readPluginState(request.installRoot)
  const entry = catalogEntry(
    manifest,
    version,
    request.source ?? 'bundled',
    request.trust !== undefined,
    request.riskTier ?? '',
    request.marketplaceDir ?? null,
  )
  const decision = evaluate(entry, policy, { installed: true })
  if (!isEnabled(state, request.pluginId)) {
    throw new PluginRunError('PLUGIN_INELIGIBLE', `Plugin ${request.pluginId} is disabled.`, [
      { code: 'plugin:disabled', message: 'the plugin is disabled' },
    ])
  }
  if (!decision.eligible) {
    throw new PluginRunError(
      'PLUGIN_INELIGIBLE',
      `Plugin ${request.pluginId} is not eligible: ${decision.reasons.map((reason) => reason.code).join(', ')}.`,
      decision.reasons,
    )
  }

  const widget = widgetOf(manifest)
  if (widget === undefined) {
    const source: PluginSourceStatus = {
      type: '',
      state: 'blank',
      reason: 'no-widget',
      human: 'This plugin adds no card to your dashboard.',
      checkedAt: '',
    }
    return {
      pluginId: request.pluginId,
      version,
      state: 'blank',
      cause: source.human,
      checkedAt: '',
      elements: [],
      source,
    }
  }

  const permissions = manifest.permissions
  const readGlobs =
    permissions !== null && typeof permissions === 'object'
      ? stringList(
          (
            (permissions as Record<string, unknown>).filesystem as
              | Record<string, unknown>
              | undefined
          )?.read,
        )
      : []
  const dataDir = join(request.installRoot, 'data', request.pluginId)
  mkdirSync(dataDir, { recursive: true })
  const sourceDeclaration =
    widget.dataSource !== null && typeof widget.dataSource === 'object'
      ? (widget.dataSource as Record<string, unknown>)
      : {}
  const source = readSource(sourceDeclaration, {
    workspaceDir: request.workspaceDir,
    dataDir,
    now,
    readGlobs,
  })

  const schema = readUiSchema(versionDir, widget.render)
  let elements: PluginRunResult['elements'] = []
  if (source.state !== 'blank' && schema !== null) {
    try {
      elements = renderElements(schema, source.bindings)
    } catch {
      throw new PluginRunError(
        'PLUGIN_RUN_FAILED',
        `Plugin ${request.pluginId} could not be rendered.`,
      )
    }
  }
  const status: PluginSourceStatus = {
    type: String(sourceDeclaration.type ?? ''),
    state: source.state,
    reason: source.reason,
    human: source.human,
    checkedAt: source.asOf,
    ...(source.files.length > 0 ? { file: source.files[0] as string } : {}),
  }
  return {
    pluginId: request.pluginId,
    version,
    state: source.state,
    cause: source.state === 'ok' ? '' : source.human,
    checkedAt: source.asOf,
    elements,
    source: status,
  }
}

/** Every installed plugin with its enabled state and policy decision. */
export const listPlugins = (request: {
  readonly installRoot: string
  readonly policy?: PluginPolicy
  readonly marketplaceDir?: string | null
  readonly trust?: TrustVerifier
  readonly riskTiers?: Readonly<Record<string, string>>
}): PluginSummary[] => {
  const policy = request.policy ?? loadEffectivePolicy(request.marketplaceDir ?? null).policy
  const state = readPluginState(request.installRoot)
  const lock = readLockFileSafely(request.installRoot)
  const summaries: PluginSummary[] = []
  for (const [id, version] of Object.entries(lock)) {
    const versionDir = join(request.installRoot, `${id}-${version}`)
    const enabled = isEnabled(state, id)
    if (!existsSync(versionDir)) {
      summaries.push({
        id,
        name: id,
        version,
        publisher: '',
        category: '',
        enabled,
        eligible: false,
        reasons: [{ code: 'plugin:missing', message: 'the installed release is not on disk' }],
      })
      continue
    }
    let manifest: Manifest
    try {
      manifest = readManifest(versionDir)
    } catch {
      continue
    }
    const entry = catalogEntry(
      manifest,
      version,
      'bundled',
      request.trust !== undefined,
      request.riskTiers?.[id] ?? '',
      request.marketplaceDir ?? null,
    )
    const decision = evaluate(entry, policy, { installed: true })
    const reasons = enabled
      ? [...decision.reasons]
      : [{ code: 'plugin:disabled', message: 'the plugin is disabled' }, ...decision.reasons]
    summaries.push({
      id,
      name: String(manifest.name ?? id),
      version,
      publisher: String(manifest.publisher ?? ''),
      category: String(manifest.category ?? ''),
      enabled,
      eligible: enabled && decision.eligible,
      reasons,
    })
  }
  return summaries.sort((left, right) => left.id.localeCompare(right.id))
}

const readLockFileSafely = (installRoot: string): Record<string, string> => {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(installRoot, 'lock.json'), 'utf8'))
    if (raw === null || typeof raw !== 'object') return {}
    const plugins = (raw as { plugins?: unknown }).plugins
    if (plugins === null || typeof plugins !== 'object') return {}
    return Object.fromEntries(
      Object.entries(plugins as Record<string, unknown>)
        .filter(([, value]) => value !== null && typeof value === 'object')
        .map(([id, value]) => [id, String((value as { version?: unknown }).version ?? '')])
        .filter(([, version]) => Boolean(version)),
    )
  } catch {
    return {}
  }
}
