import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MarketplaceEntry, PluginEligibilityReason } from '../../shared/plugins'
import {
  applyGovernance,
  type CatalogEntry,
  evaluate,
  loadEffectivePolicy,
  loadGovernance,
  type PluginPolicy,
} from './eligibility'
import {
  installedPlugins,
  installFromRegistry,
  loadIndex,
  type RegistryIndex,
  type RegistryPlugin,
  type RegistryRelease,
  readLock,
} from './registry'
import { listPlugins, readPluginState, writePluginState } from './runner'
import type { TrustVerifier } from './trust'

/**
 * The marketplace host: read the local catalog, install one pinned release
 * through the registry's trust-checked path, and flip a plugin's enabled state.
 *
 * The catalog is a local index document (the same schema the registry already
 * parses), so the marketplace never reaches the network. Every mutation
 * returns the refreshed entries so the renderer has one shape to draw.
 */

export type MarketplaceErrorCode =
  | 'marketplace:unavailable'
  | 'plugin:not-installed'
  | 'plugin:ineligible'
  | 'plugin:untrusted'

export class MarketplaceError extends Error {
  readonly code: MarketplaceErrorCode

  constructor(code: MarketplaceErrorCode, message: string) {
    super(message)
    this.name = 'MarketplaceError'
    this.code = code
  }
}

export interface MarketplaceHostOptions {
  readonly marketplaceDir: string
  readonly installRoot: string
  readonly trust?: TrustVerifier | undefined
  readonly riskTiers?: (() => Readonly<Record<string, string>>) | undefined
  readonly now?: (() => number) | undefined
}

export interface MarketplaceHost {
  list(): MarketplaceEntry[]
  install(pluginId: string, version?: string): MarketplaceEntry[]
  setEnabled(pluginId: string, enabled: boolean): MarketplaceEntry[]
}

const INDEX_FILE = 'index.json'

/** The local catalog, or null when no marketplace is configured. */
const readCatalog = (marketplaceDir: string): RegistryIndex | null => {
  const path = join(marketplaceDir, INDEX_FILE)
  if (!existsSync(path)) return null
  try {
    return loadIndex(readFileSync(path))
  } catch (error) {
    throw new MarketplaceError(
      'marketplace:unavailable',
      `The marketplace catalog could not be read: ${error instanceof Error ? error.message : 'invalid index'}.`,
    )
  }
}

const latestRelease = (releases: readonly RegistryRelease[], latest: string): RegistryRelease => {
  const release = releases.find((item) => item.version === latest) ?? releases.at(-1)
  if (release === undefined) {
    throw new MarketplaceError('marketplace:unavailable', 'The catalog entry has no release.')
  }
  return release
}

/** One reason per code: the policy decision and the runner summary overlap. */
const mergeReasons = (
  ...groups: readonly (readonly PluginEligibilityReason[])[]
): PluginEligibilityReason[] => {
  const merged = new Map<string, PluginEligibilityReason>()
  for (const group of groups) {
    for (const reason of group) if (!merged.has(reason.code)) merged.set(reason.code, reason)
  }
  return [...merged.values()]
}

/**
 * The policy decision for one catalog release.
 *
 * The catalog only serves releases the trust store verified, so the entry is
 * signed by construction; yank is the release's own flag and quarantine comes
 * from the administrator's governance record.
 */
const decide = (
  plugin: RegistryPlugin,
  release: RegistryRelease,
  version: string,
  policy: PluginPolicy,
  governance: Record<string, unknown>,
  installed: boolean,
): { readonly eligible: boolean; readonly reasons: readonly PluginEligibilityReason[] } => {
  const entry: CatalogEntry = applyGovernance(
    {
      id: plugin.id,
      version,
      source: 'bundled',
      publisher: plugin.publisher,
      category: plugin.category,
      riskTier: plugin.risk,
      signature: { status: 'signed' },
      // Only the release being decided can carry its yank: the latest release's
      // flag must not block an installed older release that is not yanked.
      ...(release.yanked && release.version === version ? { yanked: true } : {}),
    },
    governance,
  )
  return evaluate(entry, policy, { installed })
}

/** The yanked `id@version` pair set the runner needs to refuse a yanked install. */
const yankedReleases = (catalog: RegistryIndex | null): ReadonlySet<string> =>
  new Set(
    (catalog?.plugins ?? []).flatMap((plugin) =>
      plugin.releases
        .filter((release) => release.yanked)
        .map((release) => `${plugin.id}@${release.version}`),
    ),
  )

export const createMarketplaceHost = (options: MarketplaceHostOptions): MarketplaceHost => {
  const summaries = (catalog: RegistryIndex | null = readCatalog(options.marketplaceDir)) =>
    listPlugins({
      installRoot: options.installRoot,
      marketplaceDir: options.marketplaceDir,
      ...(options.trust === undefined ? {} : { trust: options.trust }),
      ...(options.riskTiers === undefined ? {} : { riskTiers: options.riskTiers() }),
      yankedReleases: yankedReleases(catalog),
    })

  const list = (): MarketplaceEntry[] => {
    const catalog = readCatalog(options.marketplaceDir)
    if (catalog === null) return []
    const installed = installedPlugins(options.installRoot)
    const state = readPluginState(options.installRoot)
    const current = summaries(catalog)
    const policy = loadEffectivePolicy(options.marketplaceDir).policy
    const governance = loadGovernance(options.marketplaceDir)
    return catalog.plugins.map((plugin) => {
      const release = latestRelease(plugin.releases, plugin.latest)
      const local = installed[plugin.id]
      const summary = current.find((item) => item.id === plugin.id)
      const version = local?.version ?? release.version
      const decision = decide(plugin, release, version, policy, governance, local !== undefined)
      const reasons = mergeReasons(decision.reasons, summary?.reasons ?? [])
      // Enabled is what the user can act on: a stored intent blocked by the
      // kill switch, a yank or a quarantine is reported disabled, and lifting
      // the block restores it because the intent itself is not overwritten.
      const blocked = reasons.some((reason) => reason.code !== 'plugin:disabled')
      return {
        id: plugin.id,
        name: plugin.name || plugin.id,
        version,
        publisher: plugin.publisher,
        category: plugin.category,
        risk: plugin.risk,
        summary: release.changelog || plugin.tags.join(' · '),
        installed: local !== undefined,
        enabled:
          local !== undefined &&
          !blocked &&
          (summary?.enabled ?? state.plugins[plugin.id]?.enabled ?? false),
        eligible: !blocked,
        reasons,
      }
    })
  }

  const install = (pluginId: string, version?: string): MarketplaceEntry[] => {
    const catalog = readCatalog(options.marketplaceDir)
    if (catalog === null) {
      throw new MarketplaceError('marketplace:unavailable', 'There is no marketplace catalog.')
    }
    const plugin = catalog.plugins.find((item) => item.id === pluginId)
    if (plugin === undefined) {
      throw new MarketplaceError('marketplace:unavailable', `There is no plugin ${pluginId}.`)
    }
    const release =
      version === undefined
        ? latestRelease(plugin.releases, plugin.latest)
        : plugin.releases.find((item) => item.version === version)
    if (release === undefined) {
      throw new MarketplaceError('marketplace:unavailable', `There is no release ${version}.`)
    }
    // Policy gates before anything is written: a yanked, quarantined or
    // kill-switched release must leave no install and no state behind.
    const decision = decide(
      plugin,
      release,
      release.version,
      loadEffectivePolicy(options.marketplaceDir).policy,
      loadGovernance(options.marketplaceDir),
      readLock(options.installRoot, pluginId) !== undefined,
    )
    if (!decision.eligible) {
      throw new MarketplaceError(
        'plugin:ineligible',
        `Plugin ${pluginId} ${release.version} cannot be installed: ${decision.reasons.map((reason) => reason.code).join(', ')}.`,
      )
    }
    if (options.trust === undefined) {
      throw new MarketplaceError(
        'plugin:untrusted',
        'The plugin trust store is not available, so nothing can be installed.',
      )
    }
    // A fresh install starts disabled: running a plugin is a separate decision.
    // The state is written first, so a failed write cannot leave a just-installed
    // plugin enabled by the runner's default; a failed install restores it.
    const state = readPluginState(options.installRoot)
    writePluginState(options.installRoot, {
      plugins: { ...state.plugins, [pluginId]: { enabled: false } },
    })
    try {
      installFromRegistry({
        registryRoot: options.marketplaceDir,
        pluginId,
        version: release.version,
        destination: options.installRoot,
        trust: options.trust,
        ...(options.now === undefined ? {} : { now: options.now() }),
      })
    } catch (error) {
      writePluginState(options.installRoot, state)
      throw error
    }
    return list()
  }

  const setEnabled = (pluginId: string, enabled: boolean): MarketplaceEntry[] => {
    if (readLock(options.installRoot, pluginId) === undefined) {
      throw new MarketplaceError('plugin:not-installed', `Plugin ${pluginId} is not installed.`)
    }
    if (enabled) {
      const summary = summaries().find((item) => item.id === pluginId)
      const blocking = summary?.reasons.filter((reason) => reason.code !== 'plugin:disabled')
      if (blocking === undefined || blocking.length > 0) {
        throw new MarketplaceError(
          'plugin:ineligible',
          `Plugin ${pluginId} is not eligible: ${blocking?.[0]?.code ?? 'plugin:missing'}.`,
        )
      }
    }
    const state = readPluginState(options.installRoot)
    writePluginState(options.installRoot, {
      plugins: { ...state.plugins, [pluginId]: { enabled } },
    })
    return list()
  }

  return { list, install, setEnabled }
}
