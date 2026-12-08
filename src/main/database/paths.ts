import { join } from 'node:path'
import { app } from 'electron'

export const DATA_DIRECTORY_ENV = 'NEXUUS_DATA_DIR'

/**
 * Where the SQLite database lives: `NEXUUS_DATA_DIR` when set (tests, local
 * tooling), otherwise a `data` folder under Electron's per-user app data.
 * Kept apart from `database.ts` so that module stays free of Electron and can
 * be unit tested in plain Node.
 */
export const resolveDataDirectory = (): string => {
  const override = process.env[DATA_DIRECTORY_ENV]
  if (override !== undefined && override.trim().length > 0) {
    return override
  }
  return join(app.getPath('userData'), 'data')
}
