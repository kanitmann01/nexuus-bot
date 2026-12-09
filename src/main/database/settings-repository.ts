import { eq } from 'drizzle-orm'
import type { UpdateChannel } from '../../shared/ipc-contract'
import type { DatabaseHandle } from './database'
import { meta } from './schema'

/** The `meta` key that records which folder the agent reads. */
export const DATA_SOURCE_SETTING_KEY = 'data_source_path'

/** Only the ORM is needed, so tests can pass a handle without a real file. */
export type SettingsDatabase = Pick<DatabaseHandle, 'orm'>

/** Reads one setting, or null when it has never been written. */
export const getSetting = (database: SettingsDatabase, key: string): string | null => {
  const row = database.orm.select({ value: meta.value }).from(meta).where(eq(meta.key, key)).get()
  return row?.value ?? null
}

/** Creates or replaces one setting. The timestamp is injectable for tests. */
export const setSetting = (
  database: SettingsDatabase,
  key: string,
  value: string,
  now: Date = new Date(),
): void => {
  database.orm
    .insert(meta)
    .values({ key, value, updatedAt: now })
    .onConflictDoUpdate({ target: meta.key, set: { value, updatedAt: now } })
    .run()
}

export const UPDATE_CHANNEL_SETTING_KEY = 'update_channel'

export const getUpdateChannel = (database: SettingsDatabase): UpdateChannel =>
  getSetting(database, UPDATE_CHANNEL_SETTING_KEY) === 'stable' ? 'stable' : 'alpha'

export const setUpdateChannel = (database: SettingsDatabase, channel: UpdateChannel): void => {
  setSetting(database, UPDATE_CHANNEL_SETTING_KEY, channel)
}

/** The version that ran last time, written on every successful start. */
export const LAST_RUN_VERSION_SETTING_KEY = 'update_last_run_version'
/** The version the app ran before the current one, offered as a rollback target. */
export const PREVIOUS_VERSION_SETTING_KEY = 'update_previous_version'

export const getPreviousVersion = (database: SettingsDatabase): string | null =>
  getSetting(database, PREVIOUS_VERSION_SETTING_KEY)

/**
 * Called once at startup. When the running version differs from the one recorded
 * on the last start, an update (or a rollback) just happened, so the version we
 * came from was working and becomes the rollback target. The first start records
 * a baseline and offers nothing.
 */
export const recordRunningVersion = (database: SettingsDatabase, version: string): void => {
  const lastRun = getSetting(database, LAST_RUN_VERSION_SETTING_KEY)
  if (lastRun && lastRun !== version) {
    setSetting(database, PREVIOUS_VERSION_SETTING_KEY, lastRun)
  }
  setSetting(database, LAST_RUN_VERSION_SETTING_KEY, version)
}
