import { resolve } from 'node:path'
import {
  DATA_SOURCE_SETTING_KEY,
  getSetting,
  requiresLocalGeneration,
  SAMPLE_DATA_SETTING_KEY,
  SAMPLE_SOURCE_SETTING_KEY,
  type SettingsDatabase,
} from '../database/settings-repository'

/** Retained across Clear samples; a pending Ask must never span a demo transition. */
export const ASK_SOURCE_EPOCH_KEY = 'ask_source_epoch_v1'

export const askSourceEpoch = (db: SettingsDatabase): string | null => {
  try {
    if (
      requiresLocalGeneration(db) ||
      getSetting(db, 'sample_cards_seeded') !== null ||
      getSetting(db, 'sample_card_ids') !== null
    )
      return null
    // A pause/resume invalidates queued evidence and a pending approval too.
    return JSON.stringify([getSetting(db, ASK_SOURCE_EPOCH_KEY), getSetting(db, 'workbook_paused')])
  } catch {
    return null
  }
}

export const askSourceBlockMessage = (db: SettingsDatabase | undefined): string => {
  try {
    if (!db) return 'Desk sources changed. Start a new Ask to use the current sources.'
    const path = getSetting(db, DATA_SOURCE_SETTING_KEY)
    const sample = getSetting(db, SAMPLE_SOURCE_SETTING_KEY)
    if (
      getSetting(db, SAMPLE_DATA_SETTING_KEY) === '1' &&
      path &&
      sample &&
      resolve(path) === resolve(sample)
    ) {
      return 'Ask paused to keep sample data local. Clear samples on Desk, then ask again.'
    }
    if (askSourceEpoch(db) !== null)
      return 'Desk sources changed. Start a new Ask to use the current sources.'
  } catch {
    // Missing settings can never grant permission to transmit context.
  }
  return 'Ask paused because this profile could not verify that its data is no longer from the demo. Clear samples if Desk offers that option; otherwise this profile needs repair before Ask can use a provider.'
}
