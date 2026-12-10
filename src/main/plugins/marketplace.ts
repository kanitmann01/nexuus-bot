import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MarketplaceEntry } from '../../shared/plugins'
import {
  installedPlugins,
  installFromRegistry,
  loadIndex,
  type RegistryIndex,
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

export type MarketplaceErrorCode = 'marketplace:unavailable' | 'plugin:not-installed'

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

export const createMarketplaceHost = (options: MarketplaceHostOptions): MarketplaceHost => {
  const list = (): MarketplaceEntry[] => {
    const catalog = readCatalog(options.marketplaceDir)
    if (catalog === null) return []
    const installed = installedPlugins(options.installRoot)
    const state = readPluginState(options.installRoot)
    const summaries = listPlugins({
      installRoot: options.installRoot,
      marketplaceDir: options.marketplaceDir,
      ...(options.trust === undefined ? {} : { trust: options.trust }),
      ...(options.riskTiers === undefined ? {} : { riskTiers: options.riskTiers() }),
    })
    return catalog.plugins.map((plugin) => {
      const release = latestRelease(plugin.releases, plugin.latest)
      const local = installed[plugin.id]
      const summary = summaries.find((item) => item.id === plugin.id)
      return {
        id: plugin.id,
        name: plugin.name || plugin.id,
        version: local?.version ?? release.version,
        publisher: plugin.publisher,
        category: plugin.category,
        risk: plugin.risk,
        summary: release.changelog || plugin.tags.join(' · '),
        installed: local !== undefined,
        enabled: summary?.enabled ?? state.plugins[plugin.id]?.enabled ?? false,
        eligible: summary?.eligible ?? true,
        reasons: summary?.reasons ?? [],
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
    installFromRegistry({
      registryRoot: options.marketplaceDir,
      pluginId,
      version: release.version,
      destination: options.installRoot,
      ...(options.trust === undefined ? {} : { trust: options.trust }),
      ...(options.now === undefined ? {} : { now: options.now() }),
    })
    // A fresh install starts disabled: running a plugin is a separate decision.
    const state = readPluginState(options.installRoot)
    writePluginState(options.installRoot, {
      plugins: { ...state.plugins, [pluginId]: { enabled: false } },
    })
    return list()
  }

  const setEnabled = (pluginId: string, enabled: boolean): MarketplaceEntry[] => {
    if (readLock(options.installRoot, pluginId) === undefined) {
      throw new MarketplaceError('plugin:not-installed', `Plugin ${pluginId} is not installed.`)
    }
    const state = readPluginState(options.installRoot)
    writePluginState(options.installRoot, {
      plugins: { ...state.plugins, [pluginId]: { enabled } },
    })
    return list()
  }

  return { list, install, setEnabled }
}
