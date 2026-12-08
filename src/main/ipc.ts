import type { IpcMain } from 'electron'
import {
  type AppGetVersionResult,
  type AppInfo,
  appGetVersionRequestSchema,
  IPC_CHANNELS,
  type IpcError,
  type IpcErrorCode,
} from '../shared/ipc-contract'
import { isAllowedNavigationTarget, type NavigationTargets } from './security'

const failure = (code: IpcErrorCode, message: string): { ok: false; error: IpcError } => ({
  ok: false,
  error: { code, message },
})

export interface GetVersionInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly appInfo: AppInfo
  readonly navigationTargets: NavigationTargets
}

/**
 * Pure handler for `app:get-version`: trust the sender first, then validate the
 * payload, and only then do any work. Kept free of Electron so it is unit
 * testable without a running app.
 */
export const handleGetVersion = (input: GetVersionInput): AppGetVersionResult => {
  const { senderUrl, payload, appInfo, navigationTargets } = input

  if (!senderUrl || !isAllowedNavigationTarget(senderUrl, navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }

  const request = appGetVersionRequestSchema.safeParse(payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }

  return { ok: true, data: appInfo }
}

export interface IpcHandlerOptions {
  readonly appInfo: AppInfo
  readonly navigationTargets: NavigationTargets
}

export const registerIpcHandlers = (ipcMain: IpcMain, options: IpcHandlerOptions): void => {
  ipcMain.handle(IPC_CHANNELS.appGetVersion, (event, payload: unknown) =>
    handleGetVersion({
      senderUrl: event.senderFrame?.url ?? null,
      payload,
      appInfo: options.appInfo,
      navigationTargets: options.navigationTargets,
    }),
  )
}
