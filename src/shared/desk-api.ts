/**
 * The narrow API the preload script exposes to the renderer as `window.desk`.
 * Named functions and plain data only - the renderer never sees `ipcRenderer`.
 */
export interface DeskApi {
  readonly platform: string
  readonly versions: {
    readonly electron: string
    readonly chrome: string
  }
}
