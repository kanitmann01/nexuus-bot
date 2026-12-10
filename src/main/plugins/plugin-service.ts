import type { PluginRunResult, PluginSummary } from '../../shared/plugins'
import { listPlugins, runPlugin } from './runner'
import type { TrustVerifier } from './trust'

/**
 * The plugin host the main process wires into IPC: one place that decides which
 * install root, trust store and policy the runner sees.
 *
 * The workspace is a getter because the user can change the data folder while
 * the app runs; a run always reads the folder that is current when it starts.
 */
export interface PluginHost {
  list(): PluginSummary[]
  run(pluginId: string): PluginRunResult
}

export interface PluginHostOptions {
  readonly installRoot: string
  readonly marketplaceDir: string
  readonly workspaceDir: () => string
  readonly trust?: TrustVerifier | undefined
  readonly riskTiers?: (() => Readonly<Record<string, string>>) | undefined
  /** Releases the catalog marks yanked, as `id@version`; they cannot run. */
  readonly yankedReleases?: (() => ReadonlySet<string>) | undefined
  readonly now?: (() => number) | undefined
}

export const createPluginHost = (options: PluginHostOptions): PluginHost => ({
  list: () =>
    listPlugins({
      installRoot: options.installRoot,
      marketplaceDir: options.marketplaceDir,
      ...(options.trust === undefined ? {} : { trust: options.trust }),
      ...(options.riskTiers === undefined ? {} : { riskTiers: options.riskTiers() }),
      ...(options.yankedReleases === undefined ? {} : { yankedReleases: options.yankedReleases() }),
    }),
  run: (pluginId) =>
    runPlugin(
      {
        installRoot: options.installRoot,
        pluginId,
        workspaceDir: options.workspaceDir(),
        marketplaceDir: options.marketplaceDir,
        ...(options.trust === undefined ? {} : { trust: options.trust }),
        ...(options.riskTiers === undefined ? {} : { riskTiers: options.riskTiers() }),
        ...(options.yankedReleases === undefined
          ? {}
          : { yankedReleases: options.yankedReleases() }),
      },
      options.now === undefined ? {} : { now: options.now },
    ),
})
