import { contextBridge, ipcRenderer } from 'electron'
import type { DeskApi } from '../shared/desk-api'
import { IPC_CHANNELS } from '../shared/ipc-channels'

const deskApi: DeskApi = {
  getVersion: () => ipcRenderer.invoke(IPC_CHANNELS.appGetVersion),
  listInbox: () => ipcRenderer.invoke(IPC_CHANNELS.inboxList),
  getDataSource: () => ipcRenderer.invoke(IPC_CHANNELS.dataSourceGet),
  setDataSource: (path) => ipcRenderer.invoke(IPC_CHANNELS.dataSourceSet, { path }),
  pickDataSource: () => ipcRenderer.invoke(IPC_CHANNELS.dataSourcePick),
  setSecret: (name, value) => ipcRenderer.invoke(IPC_CHANNELS.secretSet, { name, value }),
  getSecret: (name) => ipcRenderer.invoke(IPC_CHANNELS.secretGet, { name }),
  hasSecret: (name) => ipcRenderer.invoke(IPC_CHANNELS.secretHas, { name }),
  deleteSecret: (name) => ipcRenderer.invoke(IPC_CHANNELS.secretDelete, { name }),
  chatWithModel: (request) => ipcRenderer.invoke(IPC_CHANNELS.modelChat, request),
  getWorkbookDelta: () => ipcRenderer.invoke(IPC_CHANNELS.workbookDelta, {}),
  getBrief: () => ipcRenderer.invoke(IPC_CHANNELS.briefGet, {}),
  getUpdateState: () => ipcRenderer.invoke(IPC_CHANNELS.updateState),
  checkForUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.updateCheck),
  downloadUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.updateDownload),
  installUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.updateInstall),
  getUpdateChannel: () => ipcRenderer.invoke(IPC_CHANNELS.updateGetChannel),
  setUpdateChannel: (channel) => ipcRenderer.invoke(IPC_CHANNELS.updateSetChannel, { channel }),
  getUpdateFeed: () => ipcRenderer.invoke(IPC_CHANNELS.updateGetFeed),
}

contextBridge.exposeInMainWorld('desk', deskApi)
