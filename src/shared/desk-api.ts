import type {
  AppGetVersionResult,
  InboxListResult,
  SecretDeleteResult,
  SecretGetResult,
  SecretSetResult,
} from './ipc-contract'

/**
 * The narrow API the preload script exposes to the renderer as `window.desk`.
 * Named functions only - the renderer never sees `ipcRenderer`.
 */
export interface DeskApi {
  getVersion(): Promise<AppGetVersionResult>
  listInbox(): Promise<InboxListResult>
  setSecret(name: string, value: string): Promise<SecretSetResult>
  getSecret(name: string): Promise<SecretGetResult>
  deleteSecret(name: string): Promise<SecretDeleteResult>
}
