import type { SettingEntry } from '../../shared/ipc-contract'
import {
  SETTING_DEFINITIONS,
  type SettingDefinition,
  type SettingValue,
  settingDefinition,
} from '../../shared/settings'
import type { DatabaseHandle } from '../database/database'
import { getSetting, setSetting } from '../database/settings-repository'

/** Only the ORM is needed, so tests can pass a handle without a real file. */
export type SettingsDatabase = Pick<DatabaseHandle, 'orm'>

/** Existence only: a secret's value never reaches the settings list. */
export interface SecretPresence {
  has(name: string): boolean
}

const parseStored = (definition: SettingDefinition, raw: string | null): SettingValue => {
  if (definition.kind === 'boolean') {
    if (raw === '1') return true
    if (raw === '0') return false
    return definition.defaultValue
  }
  if (definition.kind === 'choice') {
    const match = definition.options?.find((option) => String(option) === raw)
    return match ?? definition.defaultValue
  }
  return raw ?? definition.defaultValue
}

const entryFor = (
  database: SettingsDatabase,
  definition: SettingDefinition,
  secrets?: SecretPresence,
): SettingEntry => {
  const options = definition.options ? { options: [...definition.options] } : {}
  if (definition.kind === 'secret') {
    return {
      key: definition.key,
      kind: definition.kind,
      value: null,
      hasValue: definition.secretName ? (secrets?.has(definition.secretName) ?? false) : false,
    }
  }
  return {
    key: definition.key,
    kind: definition.kind,
    value: parseStored(definition, getSetting(database, definition.key)),
    ...options,
  }
}

/** Every setting with its effective value, defaults included, in registry order. */
export const listSettingEntries = (
  database: SettingsDatabase,
  secrets?: SecretPresence,
): SettingEntry[] =>
  SETTING_DEFINITIONS.map((definition) => entryFor(database, definition, secrets))

/** One setting, or null for a key v0.1.2 never had. */
export const getSettingEntry = (
  database: SettingsDatabase,
  key: string,
  secrets?: SecretPresence,
): SettingEntry | null => {
  const definition = settingDefinition(key)
  return definition ? entryFor(database, definition, secrets) : null
}

export type SettingsWrite =
  | { readonly ok: true; readonly entry: SettingEntry }
  | { readonly ok: false; readonly message: string }

const storedText = (value: SettingValue): string => {
  if (typeof value === 'boolean') return value ? '1' : '0'
  return String(value)
}

/**
 * Validates and stores one value with v0.1.2's rules: booleans as "1"/"0",
 * choices only from their allowed list, text exactly as given. Each call reads
 * and writes the database, so the next action sees the new value with no
 * restart. Secrets are refused here and saved through the secret store.
 */
export const setSettingEntry = (
  database: SettingsDatabase,
  key: string,
  value: SettingValue,
  now: Date = new Date(),
): SettingsWrite => {
  const definition = settingDefinition(key)
  if (!definition) return { ok: false, message: 'Unknown setting.' }
  if (definition.kind === 'secret') {
    return { ok: false, message: 'Secret settings are saved through the secret store.' }
  }
  if (definition.kind === 'boolean' && typeof value !== 'boolean') {
    return { ok: false, message: `${key} must be on or off.` }
  }
  if (definition.kind === 'choice' && !definition.options?.some((option) => option === value)) {
    return { ok: false, message: `${key} must be one of ${definition.options?.join(', ')}.` }
  }
  if (definition.kind === 'text' && typeof value !== 'string') {
    return { ok: false, message: `${key} must be text.` }
  }
  setSetting(database, key, storedText(value), now)
  return { ok: true, entry: entryFor(database, definition) }
}
