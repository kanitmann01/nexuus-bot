import type {
  IpcError,
  IpcErrorCode,
  MarketplaceInstallIpcResult,
  MarketplaceListIpcResult,
  PluginListIpcResult,
  PluginRunIpcResult,
  PluginSetEnabledIpcResult,
} from '../../shared/ipc-contract'
import type { MarketplaceEntry, PluginRunResult, PluginSummary } from '../../shared/plugins'
import {
  marketplaceInstallRequestSchema,
  marketplaceListRequestSchema,
  pluginListRequestSchema,
  pluginRunRequestSchema,
  pluginSetEnabledRequestSchema,
} from '../../shared/plugins'
import { isAllowedNavigationTarget, type NavigationTargets } from '../security'
import { MarketplaceError } from './marketplace'
import { RegistryError } from './registry'
import { PluginRunError } from './runner'
import { TrustError } from './trust'

/**
 * IPC handlers for the plugin runner and the marketplace.
 *
 * The order is the same as every other channel: trust the sender first, then
 * validate the payload, and only then do any work. A known error keeps its
 * stable code; anything unexpected becomes INTERNAL so no path or stack trace
 * crosses the bridge.
 */

const failure = (code: IpcErrorCode, message: string): { ok: false; error: IpcError } => ({
  ok: false,
  error: { code, message },
})

const untrusted = (senderUrl: string | null, navigationTargets: NavigationTargets): boolean =>
  !senderUrl || !isAllowedNavigationTarget(senderUrl, navigationTargets)

/** Map a marketplace/registry failure onto the typed envelope, never leaking paths. */
const marketplaceFailure = (error: unknown): { ok: false; error: IpcError } => {
  if (error instanceof TrustError) {
    return failure('PLUGIN_UNTRUSTED', 'The plugin could not be trusted, so it was not installed.')
  }
  if (error instanceof MarketplaceError) {
    switch (error.code) {
      case 'marketplace:unavailable':
        return failure('MARKETPLACE_UNAVAILABLE', 'The marketplace catalog is not available.')
      case 'plugin:not-installed':
        return failure('PLUGIN_NOT_INSTALLED', 'That plugin is not installed.')
      case 'plugin:ineligible':
        return failure('PLUGIN_INELIGIBLE', 'That plugin is not eligible to run.')
      case 'plugin:untrusted':
        return failure('PLUGIN_UNTRUSTED', 'The plugin trust store is not available.')
    }
  }
  if (error instanceof RegistryError) {
    return failure('PLUGIN_INSTALL_FAILED', 'The plugin could not be installed.')
  }
  return failure('INTERNAL', 'The app could not complete the request.')
}

export const handlePluginListRequest = (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly list: () => PluginSummary[]
}): PluginListIpcResult => {
  if (untrusted(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!pluginListRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  try {
    return { ok: true, data: input.list() }
  } catch {
    return failure('INTERNAL', 'The app could not complete the request.')
  }
}

export const handlePluginRunRequest = (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly run: (pluginId: string) => PluginRunResult
}): PluginRunIpcResult => {
  if (untrusted(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const parsed = pluginRunRequestSchema.safeParse(input.payload)
  if (!parsed.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  try {
    return { ok: true, data: input.run(parsed.data.pluginId) }
  } catch (error) {
    if (error instanceof PluginRunError) {
      return failure(error.code, error.message)
    }
    return failure('INTERNAL', 'The app could not complete the request.')
  }
}

export const handleMarketplaceListRequest = (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly list: () => MarketplaceEntry[]
}): MarketplaceListIpcResult => {
  if (untrusted(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!marketplaceListRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  try {
    return { ok: true, data: input.list() }
  } catch (error) {
    return marketplaceFailure(error)
  }
}

export const handleMarketplaceInstallRequest = (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly install: (pluginId: string, version?: string) => MarketplaceEntry[]
}): MarketplaceInstallIpcResult => {
  if (untrusted(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const parsed = marketplaceInstallRequestSchema.safeParse(input.payload)
  if (!parsed.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  try {
    return {
      ok: true,
      data:
        parsed.data.version === undefined
          ? input.install(parsed.data.pluginId)
          : input.install(parsed.data.pluginId, parsed.data.version),
    }
  } catch (error) {
    return marketplaceFailure(error)
  }
}

export const handlePluginSetEnabledRequest = (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly setEnabled: (pluginId: string, enabled: boolean) => MarketplaceEntry[]
}): PluginSetEnabledIpcResult => {
  if (untrusted(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const parsed = pluginSetEnabledRequestSchema.safeParse(input.payload)
  if (!parsed.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  try {
    return { ok: true, data: input.setEnabled(parsed.data.pluginId, parsed.data.enabled) }
  } catch (error) {
    return marketplaceFailure(error)
  }
}
