import type {
  IpcError,
  IpcErrorCode,
  PluginListIpcResult,
  PluginRunIpcResult,
} from '../../shared/ipc-contract'
import type { PluginRunResult, PluginSummary } from '../../shared/plugins'
import { pluginListRequestSchema, pluginRunRequestSchema } from '../../shared/plugins'
import { isAllowedNavigationTarget, type NavigationTargets } from '../security'
import { PluginRunError } from './runner'

/**
 * IPC handlers for the plugin runner.
 *
 * The order is the same as every other channel: trust the sender first, then
 * validate the payload, and only then do any work. A PluginRunError keeps its
 * stable code; anything unexpected becomes INTERNAL so no path or stack trace
 * crosses the bridge.
 */

const failure = (code: IpcErrorCode, message: string): { ok: false; error: IpcError } => ({
  ok: false,
  error: { code, message },
})

const untrusted = (senderUrl: string | null, navigationTargets: NavigationTargets): boolean =>
  !senderUrl || !isAllowedNavigationTarget(senderUrl, navigationTargets)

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
