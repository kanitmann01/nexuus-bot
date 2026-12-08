import type { AppGetVersionResult, InboxListResult } from './ipc-contract'

/**
 * The narrow API the preload script exposes to the renderer as `window.desk`.
 * Named functions only - the renderer never sees `ipcRenderer`.
 */
export interface DeskApi {
  getVersion(): Promise<AppGetVersionResult>
  listInbox(): Promise<InboxListResult>
}
