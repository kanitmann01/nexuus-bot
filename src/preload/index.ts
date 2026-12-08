import { contextBridge } from 'electron'
import type { DeskApi } from '../shared/desk-api'

const deskApi: DeskApi = {
  platform: process.platform,
  versions: {
    electron: process.versions.electron ?? 'unknown',
    chrome: process.versions.chrome ?? 'unknown',
  },
}

contextBridge.exposeInMainWorld('desk', deskApi)
