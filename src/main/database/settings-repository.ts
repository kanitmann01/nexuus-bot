import { join } from 'node:path'
import { eq, inArray } from 'drizzle-orm'
import type { UpdateChannel } from '../../shared/ipc-contract'
import type { DatabaseHandle } from './database'
import { meta } from './schema'

/** The `meta` key that records which folder the agent reads. */
export const DATA_SOURCE_SETTING_KEY = 'data_source_path'

/**
 * The folder a Power Automate flow writes exported mail into. Absent means
 * mail is not connected yet; the app only ever reads this folder.
 */
export const MAIL_FOLDER_SETTING_KEY = 'mail_folder'
export const MAIL_DISCONNECTED_SETTING_KEY = 'mail_disconnected'

/** The user's own email address, used only to tell their mail from incoming mail. */
export const MAIL_SELF_ADDRESS_SETTING_KEY = 'mail_self_address'

/** The fixed folder under OneDrive that the bundled flow writes to. */
export const MAIL_FOLDER_NAME = 'Nexuus Mail'

/**
 * The OneDrive folder the flow targets by default, from the environment
 * OneDrive itself sets. Work accounts win over a personal OneDrive. Null when
 * neither is present, so the UI can say it is waiting instead of inventing a
 * path.
 */
export const defaultMailFolder = (env: NodeJS.ProcessEnv = process.env): string | null => {
  const root = (env.OneDriveCommercial || env.OneDrive || '').trim()
  return root.length > 0 ? join(root, MAIL_FOLDER_NAME) : null
}

/** The chosen mail folder, an explicit override, or the OneDrive default. */
export const getMailFolder = (
  database: SettingsDatabase,
  fallback?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): string | null => {
  if (getSetting(database, MAIL_DISCONNECTED_SETTING_KEY) === '1') return null
  const stored = getSetting(database, MAIL_FOLDER_SETTING_KEY)
  if (stored !== null && stored.trim().length > 0) return stored
  const override = (env.NEXUUS_MAIL_FOLDER ?? '').trim()
  if (override.length > 0) return override
  return fallback === undefined ? defaultMailFolder(env) : fallback
}

/**
 * Whether the folder was chosen on purpose (saved, or an explicit override),
 * rather than being the OneDrive default. A missing default is a waiting
 * state; a missing chosen folder is an error.
 */
export const hasMailFolderChoice = (
  database: SettingsDatabase,
  env: NodeJS.ProcessEnv = process.env,
): boolean => {
  const stored = getSetting(database, MAIL_FOLDER_SETTING_KEY)
  return (
    (stored !== null && stored.trim().length > 0) ||
    (env.NEXUUS_MAIL_FOLDER ?? '').trim().length > 0
  )
}

/** Set once starter inbox items have been considered, so deleting them stays deleted. */
export const INBOX_SEEDED_SETTING_KEY = 'inbox_seeded'

/** Whether the desk is showing the labelled sample data, not a real workbook. */
export const SAMPLE_DATA_SETTING_KEY = 'sample_data'

/** Set once sample rows have been written, so a clear is never undone by a re-seed. */
export const SAMPLE_DESK_SEEDED_SETTING_KEY = 'sample_desk_seeded'

export const isSampleDataActive = (database: SettingsDatabase): boolean =>
  getSetting(database, SAMPLE_DATA_SETTING_KEY) === '1'

// Present for the lifetime of the sample, independently of the selected workbook.
export const SAMPLE_SOURCE_SETTING_KEY = 'sample_source_path'

/** Only a fresh or cleanly cleared desk may generate an automatic summary.
 * A sample calendar or inbox can survive a change of workbook. A missing or
 * damaged flag alongside other sample markers is not permission to send. */
export const requiresLocalGeneration = (database: SettingsDatabase): boolean => {
  try {
    const markers = database.orm
      .select({ key: meta.key, value: meta.value })
      .from(meta)
      .where(
        inArray(meta.key, [
          SAMPLE_DATA_SETTING_KEY,
          SAMPLE_DESK_SEEDED_SETTING_KEY,
          SAMPLE_SOURCE_SETTING_KEY,
        ]),
      )
      .all()
    return markers.some(({ key, value }) => key !== SAMPLE_DATA_SETTING_KEY || value !== '0')
  } catch {
    return true
  }
}

/** Check before and after each awaited source and at dispatch. Once a read
 * observes a sample or unavailable settings, only a new read can send. */
export const beginLocalGenerationCheck = (database: SettingsDatabase): (() => boolean) => {
  let blocked = requiresLocalGeneration(database)
  return () => {
    blocked ||= requiresLocalGeneration(database)
    return blocked
  }
}

/** Set once Arrival has been completed, with or without an AI key. */
export const ARRIVAL_COMPLETED_SETTING_KEY = 'arrival_completed'

export const isArrivalCompleted = (database: SettingsDatabase): boolean =>
  getSetting(database, ARRIVAL_COMPLETED_SETTING_KEY) === 'true'

export const markArrivalCompleted = (database: SettingsDatabase, now: Date = new Date()): void => {
  setSetting(database, ARRIVAL_COMPLETED_SETTING_KEY, 'true', now)
}

/** Only the ORM is needed, so tests can pass a handle without a real file. */
export type SettingsDatabase = Pick<DatabaseHandle, 'orm'>

/** Reads one setting, or null when it has never been written. */
export const getSetting = (database: SettingsDatabase, key: string): string | null => {
  const row = database.orm.select({ value: meta.value }).from(meta).where(eq(meta.key, key)).get()
  return row?.value ?? null
}

/** The stored own address, or '' when never set (waiting-on-you detection off). */
export const getMailSelfAddress = (database: SettingsDatabase): string =>
  getSetting(database, MAIL_SELF_ADDRESS_SETTING_KEY) ?? ''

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

/** Removes one setting; a key that was never written stays absent. */
export const deleteSetting = (database: SettingsDatabase, key: string): void => {
  database.orm.delete(meta).where(eq(meta.key, key)).run()
}

export const UPDATE_CHANNEL_SETTING_KEY = 'update_channel'

export const getUpdateChannel = (database: SettingsDatabase): UpdateChannel =>
  getSetting(database, UPDATE_CHANNEL_SETTING_KEY) === 'stable' ? 'stable' : 'alpha'

export const setUpdateChannel = (database: SettingsDatabase, channel: UpdateChannel): void => {
  setSetting(database, UPDATE_CHANNEL_SETTING_KEY, channel)
}

/** The version that started last time; only used to know what we upgraded from. */
export const LAST_RUN_VERSION_SETTING_KEY = 'update_last_run_version'
/**
 * The last version that proved good by loading a window. It is a one-way marker:
 * a rollback startup never overwrites it with the version being rolled back from.
 */
export const LAST_KNOWN_GOOD_VERSION_SETTING_KEY = 'update_last_known_good_version'

const versionParts = (version: string): { core: number[]; pre: string[] } => {
  const [main = ''] = version.split('+')
  const dash = main.indexOf('-')
  return {
    core: (dash < 0 ? main : main.slice(0, dash)).split('.').map(Number),
    pre: dash < 0 ? [] : main.slice(dash + 1).split('.'),
  }
}

/** Semver precedence ignoring build metadata; negative when `a` is older than `b`. */
export const compareVersions = (a: string, b: string): number => {
  const left = versionParts(a)
  const right = versionParts(b)
  for (let i = 0; i < 3; i += 1) {
    const diff = (left.core[i] ?? 0) - (right.core[i] ?? 0)
    if (diff !== 0) return Math.sign(diff)
  }
  if (!left.pre.length || !right.pre.length) {
    return left.pre.length === right.pre.length ? 0 : left.pre.length ? -1 : 1
  }
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i += 1) {
    const x = left.pre[i]
    const y = right.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const diff = /^\d+$/.test(x) && /^\d+$/.test(y) ? Number(x) - Number(y) : x.localeCompare(y)
    if (diff !== 0) return Math.sign(diff)
  }
  return 0
}

/** Writes bookkeeping only when it changes and never lets a storage error escape. */
const remember = (database: SettingsDatabase, key: string, value: string): void => {
  try {
    if (getSetting(database, key) !== value) setSetting(database, key, value)
  } catch {
    // Version bookkeeping must never break startup or shutdown.
  }
}

/**
 * Records the version that just started and returns the one that ran before it.
 * Best effort: a storage failure returns null instead of failing startup.
 */
export const recordRunningVersion = (
  database: SettingsDatabase,
  version: string,
): string | null => {
  try {
    const previous = getSetting(database, LAST_RUN_VERSION_SETTING_KEY)
    if (previous !== version) setSetting(database, LAST_RUN_VERSION_SETTING_KEY, version)
    return previous
  } catch {
    return null
  }
}

/**
 * Called once the running version has loaded a window. The version it upgraded
 * from is known good, so it becomes the rollback target. A rollback startup
 * (previous newer than current) is ignored, which keeps the marker one-way.
 */
export const confirmRunningVersion = (
  database: SettingsDatabase,
  previous: string | null,
  current: string,
): void => {
  if (previous && compareVersions(previous, current) < 0) {
    remember(database, LAST_KNOWN_GOOD_VERSION_SETTING_KEY, previous)
  }
}

/** The rollback target, or null when the marker is missing, equal or newer. */
export const getRollbackTarget = (database: SettingsDatabase, current: string): string | null => {
  const knownGood = getSetting(database, LAST_KNOWN_GOOD_VERSION_SETTING_KEY)
  return knownGood && compareVersions(knownGood, current) < 0 ? knownGood : null
}
