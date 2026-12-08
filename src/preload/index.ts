import { contextBridge, ipcRenderer } from 'electron'
import type { DeskApi } from '../shared/desk-api'
import { IPC_CHANNELS } from '../shared/ipc-channels'

const deskApi: DeskApi = {
  getVersion: () => ipcRenderer.invoke(IPC_CHANNELS.appGetVersion),
}

contextBridge.exposeInMainWorld('desk', deskApi)
