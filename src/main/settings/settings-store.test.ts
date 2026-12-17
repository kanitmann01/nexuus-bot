// @vitest-environment node
// Ports the oracle's own table test (tests/test_server_settings_api.py:
// test_every_setting_has_a_default_and_toggles) and adds relaunch persistence.
// No harness corpus exists in this repo (D59/D87 removed it), so the oracle
// defaults are written out here instead of read from a golden file.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SETTING_DEFINITIONS } from '../../shared/settings'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { meta } from '../database/schema'
import { listSettingEntries, type SecretPresence, setSettingEntry } from './settings-store'

const ORACLE_TOGGLES: Record<string, boolean> = {
  excel_enabled: true,
  calendar_enabled: true,
  endpoint_enabled: true,
  quiet_hours: true,
  mail_enabled: false,
  mail_feeder: false,
  calendar_feeder: false,
  sample_data: false,
  semantic_memory: true,
  suggest_headers_only: false,
  memory_capture: true,
  memory_auto_approve: false,
  memory_capture_assistant: true,
  memory_capture_research: true,
  memory_capture_workbook: true,
  memory_capture_agents: true,
  learn_topics: true,
  learn_profile: true,
  autonomy: true,
  recommendations: true,
  recommend_deadlines: true,
  recommend_meetings: true,
  recommend_model_rank: true,
  auto_update: false,
  auto_update_plugins: false,
  skills_auto_create: true,
  skills_auto_refine: true,
  skills_curator: true,
  plugins_auto_create: true,
}
const ORACLE_OTHER: Record<string, number | string> = {
  daily_cap: 3,
  plugin_instance_cap: 6,
  recommend_horizon_days: 30,
  recommend_threshold: 7,
  agent_loop_minutes: 60,
  llm_base: '',
  llm_model: '',
  embeddings_model: 'text-embedding-3-small',
  mail_folder: '',
  mail_self_address: '',
  registry_path: '',
  extra_allowed_hosts: '',
  assistant_timeout_s: '60',
  presentation_timeout_s: '120',
  research_provider_url: '',
  // The one accepted diff: v0.1.2 stored text with an empty default and its
  // updater interpreted it; this app has an alpha channel by default (D-plan).
  update_channel: 'alpha',
}
const ORACLE_SECRETS = ['llm_key', 'research_provider_key']

const temporaryDirectories: string[] = []
const openHandles: DatabaseHandle[] = []

const freshDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-settings-store-'))
  temporaryDirectories.push(directory)
  return directory
}
const open = (directory: string): DatabaseHandle => {
  const handle = openDatabase(directory)
  openHandles.push(handle)
  return handle
}

afterEach(() => {
  for (const handle of openHandles.splice(0)) handle.close()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const noSecrets: SecretPresence = { has: () => false }
const readValue = (database: DatabaseHandle, key: string) =>
  listSettingEntries(database).find((entry) => entry.key === key)?.value

describe('the v0.1.2 settings surface', () => {
  it('preserves the oracle keys and defaults alongside the new workbook control', () => {
    const database = open(freshDirectory())
    const all = listSettingEntries(database, noSecrets)
    expect(all.filter(({ key }) => key === 'workbook_paused')).toEqual([
      { key: 'workbook_paused', kind: 'boolean', value: false },
    ])
    const entries = all.filter(({ key }) => key !== 'workbook_paused')
    const keys = entries.map((entry) => entry.key)
    expect(keys.sort()).toEqual(
      [...Object.keys(ORACLE_TOGGLES), ...Object.keys(ORACLE_OTHER), ...ORACLE_SECRETS].sort(),
    )
    for (const entry of entries) {
      if (entry.kind === 'secret') {
        expect(entry.value).toBeNull()
        expect(entry.hasValue).toBe(false)
      } else if (entry.key in ORACLE_TOGGLES) {
        expect(entry.value, entry.key).toBe(ORACLE_TOGGLES[entry.key])
      } else {
        expect(entry.value, entry.key).toBe(ORACLE_OTHER[entry.key])
      }
    }
  })

  it('persists every value and reads it back after a relaunch', () => {
    const directory = freshDirectory()
    const first = open(directory)
    const expected = new Map<string, boolean | number | string>()
    for (const definition of SETTING_DEFINITIONS) {
      if (definition.kind === 'secret') continue
      const next =
        definition.kind === 'boolean'
          ? !definition.defaultValue
          : definition.kind === 'choice'
            ? (definition.options?.at(-1) as number | string)
            : definition.key === 'llm_base'
              ? 'https://saved.example/v1'
              : definition.key.endsWith('_timeout_s')
                ? '42'
                : 'saved-value'
      expected.set(definition.key, next)
      expect(setSettingEntry(first, definition.key, next).ok, definition.key).toBe(true)
    }
    first.close()
    openHandles.splice(openHandles.indexOf(first), 1)

    const relaunched = open(directory)
    for (const entry of listSettingEntries(relaunched, noSecrets)) {
      if (entry.kind === 'secret') continue
      expect(entry.value, entry.key).toBe(expected.get(entry.key))
    }
  })

  it('stores booleans as the oracle 1/0 text and keeps text exact', () => {
    const database = open(freshDirectory())
    setSettingEntry(database, 'mail_enabled', true)
    setSettingEntry(database, 'mail_folder', 'D:/mail with spaces')
    const rows = database.orm.select().from(meta).all()
    expect(rows.map(({ key, value }) => ({ key, value }))).toEqual(
      expect.arrayContaining([
        { key: 'mail_enabled', value: '1' },
        { key: 'mail_folder', value: 'D:/mail with spaces' },
      ]),
    )
  })

  it('rejects an unknown key, a value outside a choice, and a wrongly typed value', () => {
    const database = open(freshDirectory())
    expect(setSettingEntry(database, 'not_a_setting', true)).toEqual({
      ok: false,
      message: 'Unknown setting.',
    })
    expect(setSettingEntry(database, 'daily_cap', 2).ok).toBe(false)
    expect(setSettingEntry(database, 'autonomy', 'yes').ok).toBe(false)
    expect(setSettingEntry(database, 'llm_model', 7).ok).toBe(false)
    expect(listSettingEntries(database)).toHaveLength(SETTING_DEFINITIONS.length)
    expect(database.orm.select().from(meta).all()).toEqual([])
  })

  it('rejects an llm_base that is not http(s) and a timeout that is not finite', () => {
    const database = open(freshDirectory())
    for (const value of ['not a url', 'ftp://example.test/v1', 'file:///tmp/model']) {
      expect(setSettingEntry(database, 'llm_base', value)).toEqual({
        ok: false,
        message: 'llm_base must be an http(s) URL.',
      })
    }
    for (const key of ['assistant_timeout_s', 'presentation_timeout_s']) {
      for (const value of ['', 'soon', 'Infinity', 'NaN']) {
        expect(setSettingEntry(database, key, value)).toEqual({
          ok: false,
          message: `${key} must be a finite number.`,
        })
      }
    }
    expect(database.orm.select().from(meta).all()).toEqual([])
    expect(setSettingEntry(database, 'llm_base', 'http://127.0.0.1:11434/v1').ok).toBe(true)
    expect(setSettingEntry(database, 'assistant_timeout_s', '30').ok).toBe(true)
  })

  it('never writes a secret value into the settings table', () => {
    const database = open(freshDirectory())
    const secrets: SecretPresence = { has: (name) => name === 'ai-provider-key' }
    expect(setSettingEntry(database, 'llm_key', 'sk-plain')).toEqual({
      ok: false,
      message: 'Secret settings are saved through the secret store.',
    })
    expect(database.orm.select().from(meta).all()).toEqual([])
    expect(listSettingEntries(database, secrets).find((entry) => entry.key === 'llm_key')).toEqual({
      key: 'llm_key',
      kind: 'secret',
      value: null,
      hasValue: true,
    })
  })

  it('falls back to the default for a stored value that is no longer valid', () => {
    const database = open(freshDirectory())
    setSettingEntry(database, 'daily_cap', 1)
    database.sqlite.prepare("UPDATE meta SET value = '99' WHERE key = 'daily_cap'").run()
    expect(readValue(database, 'daily_cap')).toBe(3)
  })

  it('applies a change to the next read with no cached snapshot', () => {
    const database = open(freshDirectory())
    expect(readValue(database, 'llm_base')).toBe('')
    setSettingEntry(database, 'llm_base', 'https://next.example/v1')
    expect(readValue(database, 'llm_base')).toBe('https://next.example/v1')
  })
})
