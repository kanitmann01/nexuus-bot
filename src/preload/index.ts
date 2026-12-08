import { contextBridge, ipcRenderer } from 'electron'
import type { DeskApi } from '../shared/desk-api'
import { IPC_CHANNELS } from '../shared/ipc-channels'

const deskApi: DeskApi = {
  getVersion: () => ipcRenderer.invoke(IPC_CHANNELS.appGetVersion),
  listInbox: () => ipcRenderer.invoke(IPC_CHANNELS.inboxList),
  setSecret: (name, value) => ipcRenderer.invoke(IPC_CHANNELS.secretSet, { name, value }),
  getSecret: (name) => ipcRenderer.invoke(IPC_CHANNELS.secretGet, { name }),
  deleteSecret: (name) => ipcRenderer.invoke(IPC_CHANNELS.secretDelete, { name }),
}

contextBridge.exposeInMainWorld('desk', deskApi)
