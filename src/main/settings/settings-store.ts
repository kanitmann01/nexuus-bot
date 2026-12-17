import { randomUUID } from 'node:crypto'
import type { SettingEntry } from '../../shared/ipc-contract'
import {
  isWorkbookPauseMarker,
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
  const stored = getSetting(database, definition.key)
  return {
    key: definition.key,
    kind: definition.kind,
    value:
      definition.key === 'workbook_paused'
        ? isWorkbookPauseMarker(stored)
        : parseStored(definition, stored),
    ...options,
  }
}

/** Every setting with its effective value, defaults included, in registry order. */
export const listSettingEntries = (
  database: SettingsDatabase,
  secrets?: SecretPresence,
): SettingEntry[] =>
  SETTING_DEFINITIONS.map((definition) => entryFor(database, definition, secrets))

export type SettingsWrite =
  | { readonly ok: true; readonly entry: SettingEntry }
  | { readonly ok: false; readonly message: string }

const storedText = (value: SettingValue): string => {
  if (typeof value === 'boolean') return value ? '1' : '0'
  return String(value)
}

const TIMEOUT_KEYS = new Set(['assistant_timeout_s', 'presentation_timeout_s'])

/** An empty base is the documented "no AI connection saved" state. */
const isHttpUrl = (value: string): boolean => {
  if (value.trim() === '') return true
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/** A key-specific rule that v0.1.2's registry did not express as a kind. */
const textProblem = (key: string, value: string): string | null => {
  if (key === 'llm_base' && !isHttpUrl(value)) {
    return 'llm_base must be an http(s) URL.'
  }
  if (TIMEOUT_KEYS.has(key) && (value.trim() === '' || !Number.isFinite(Number(value)))) {
    return `${key} must be a finite number.`
  }
  return null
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
  if (definition.kind === 'text') {
    const problem = textProblem(key, value as string)
    if (problem) return { ok: false, message: problem }
  }
  setSetting(
    database,
    key,
    key === 'workbook_paused' ? `${storedText(value)}:${randomUUID()}` : storedText(value),
    now,
  )
  return { ok: true, entry: entryFor(database, definition) }
}
