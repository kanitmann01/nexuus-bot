import type { IpcMain } from 'electron'
import {
  type AppGetVersionResult,
  type AppInfo,
  appGetVersionRequestSchema,
  type InboxItem,
  type InboxListResult,
  IPC_CHANNELS,
  type IpcError,
  type IpcErrorCode,
  type IpcResult,
  inboxListRequestSchema,
} from '../shared/ipc-contract'
import { isAllowedNavigationTarget, type NavigationTargets } from './security'

const failure = (code: IpcErrorCode, message: string): { ok: false; error: IpcError } => ({
  ok: false,
  error: { code, message },
})

/**
 * Runs a handler and converts an unexpected exception into the typed INTERNAL
 * envelope. The exception itself never crosses the bridge, so no stack trace or
 * implementation detail can leak into the renderer.
 */
export const guardIpcHandler = <T>(run: () => IpcResult<T>): IpcResult<T> => {
  try {
    return run()
  } catch {
    return failure('INTERNAL', 'The app could not complete the request.')
  }
}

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
  readonly listInbox: () => InboxItem[]
}

export interface ListInboxInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly listInbox: () => InboxItem[]
}

/** Pure handler for `inbox:list`: same trust-then-validate order as the version call. */
export const handleListInbox = (input: ListInboxInput): InboxListResult => {
  const { senderUrl, payload, navigationTargets, listInbox } = input

  if (!senderUrl || !isAllowedNavigationTarget(senderUrl, navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }

  const request = inboxListRequestSchema.safeParse(payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }

  return { ok: true, data: listInbox() }
}

export const registerIpcHandlers = (ipcMain: IpcMain, options: IpcHandlerOptions): void => {
  ipcMain.handle(IPC_CHANNELS.appGetVersion, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleGetVersion({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        appInfo: options.appInfo,
        navigationTargets: options.navigationTargets,
      }),
    ),
  )

  ipcMain.handle(IPC_CHANNELS.inboxList, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleListInbox({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        listInbox: options.listInbox,
      }),
    ),
  )
}
