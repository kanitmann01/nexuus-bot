import { contextBridge } from 'electron'
import type { DeskApi } from '../shared/desk-api'

const deskApi: DeskApi = {
  platform: process.platform,
  versions: {
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
  },
}

contextBridge.exposeInMainWorld('desk', deskApi)
