import { resolve } from 'node:path'
import type { DataSourceCheck, DataSourceInfo } from '../shared/ipc-contract'
import type { DatabaseHandle } from './database/database'
import { DATA_SOURCE_SETTING_KEY, getSetting, setSetting } from './database/settings-repository'
import { checkWorkbookFolder } from './workbook/workbook-check'

/** Only the ORM is needed, so tests can pass a handle without a real file. */
export type DataSourceDatabase = Pick<DatabaseHandle, 'orm'>

/** The operations the IPC layer exposes for the first-run data source choice. */
export interface DataSourceApi {
  get(): DataSourceInfo
  /** Persists `path`, or the app default when null. Returns what was stored. */
  set(path: string | null): { path: string }
  /** Opens the native folder picker; null when the user cancels. */
  pick(): Promise<string | null>
  /** Inspects `path` (or the app default when null) for a readable workbook. */
  check(path: string | null): Promise<DataSourceCheck>
}

/**
 * The data source is the folder the agent reads. It lives in the `meta` store
 * so the choice survives restarts; the app's own database stays in the app data
 * directory. Paths are resolved in the main process so the renderer can never
 * decide how a relative path is interpreted.
 */
export const createDataSourceApi = (
  database: DataSourceDatabase,
  defaultPath: string,
  pickFolder: () => Promise<string | null>,
): DataSourceApi => {
  const normalizedDefault = resolve(defaultPath)

  return {
    get: () => {
      const stored = getSetting(database, DATA_SOURCE_SETTING_KEY)
      if (stored === null) {
        return { path: normalizedDefault, isDefault: true }
      }
      return { path: stored, isDefault: stored === normalizedDefault }
    },
    set: (path) => {
      const stored = path === null ? normalizedDefault : resolve(path)
      setSetting(database, DATA_SOURCE_SETTING_KEY, stored)
      return { path: stored }
    },
    pick: async () => {
      const picked = await pickFolder()
      return picked === null ? null : resolve(picked)
    },
    check: (path) => checkWorkbookFolder(path === null ? normalizedDefault : path, database),
  }
}
