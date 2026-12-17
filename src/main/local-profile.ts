import { type LocalProfile, localProfileSchema } from '../shared/local-profile'
import type { DatabaseHandle } from './database/database'
import { getSetting, isArrivalCompleted, setSetting } from './database/settings-repository'

type ProfileDatabase = Pick<DatabaseHandle, 'orm'>
const PROFILE_KEY = 'local_profile_v1'
const LOCAL_ONLY: LocalProfile = { name: '', backgroundAi: false }

/** Uses the existing per-OS-account DB. No auth, extra database or key copying. */
export const readLocalProfile = (database: ProfileDatabase): LocalProfile => {
  const raw = getSetting(database, PROFILE_KEY)
  if (raw === null) {
    // Already-completed installations predate profile settings; don't change
    // how their existing AI setup works just because the app was upgraded.
    return { ...LOCAL_ONLY, backgroundAi: isArrivalCompleted(database) }
  }
  try {
    return localProfileSchema.parse(JSON.parse(raw))
  } catch {
    return { ...LOCAL_ONLY }
  }
}

export const saveLocalProfile = (
  database: ProfileDatabase,
  profile: LocalProfile,
): LocalProfile => {
  const validated = localProfileSchema.parse(profile)
  setSetting(database, PROFILE_KEY, JSON.stringify(validated))
  return validated
}

/** Both this write and the arrival marker run in one transaction. Closing or
 * skipping a fresh setup can never turn a missing preference into legacy consent. */
export const ensureFirstRunProfile = (database: ProfileDatabase): void => {
  if (!isArrivalCompleted(database) && getSetting(database, PROFILE_KEY) === null)
    saveLocalProfile(database, LOCAL_ONLY)
}

export const canRunBackgroundAi = (database: ProfileDatabase): boolean => {
  try {
    return isArrivalCompleted(database) && readLocalProfile(database).backgroundAi
  } catch {
    return false
  }
}
