// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import {
  handleActivityExport,
  handleActivityList,
  handleDeleteSecret,
  handleSetSecret,
  handleSettingsSet,
} from '../ipc'
import { createMemoryGate } from '../memory/memory-gate'
import type { SecretStore } from '../secrets/secrets'
import { createActivityRecorder, listActivityForExport } from './activity-store'

const appFileUrl = 'file:///C:/app/out/renderer/index.html'
const navigationTargets = { appFileUrl, devServerUrl: undefined }

const directories: string[] = []
const handles: DatabaseHandle[] = []

const openTempDatabase = (): DatabaseHandle => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-activity-'))
  directories.push(directory)
  const handle = openDatabase(directory)
  handles.push(handle)
  return handle
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const secretStore = (overrides: Partial<SecretStore> = {}): SecretStore => ({
  set: () => undefined,
  get: () => null,
  has: () => false,
  delete: () => true,
  ...overrides,
})

describe('handleActivityList', () => {
  // pins: a foreign frame never reads the trail
  it('rejects an untrusted sender', () => {
    expect(
      handleActivityList({
        senderUrl: 'https://evil.example',
        payload: {},
        navigationTargets,
        database: openTempDatabase(),
      }),
    ).toEqual({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) },
    })
  })

  // pins: filters are validated before any read
  it('rejects a malformed payload', () => {
    for (const payload of [
      { kind: 'Everything' },
      { search: 7 },
      { offset: -1 },
      { extra: true },
    ]) {
      expect(
        handleActivityList({
          senderUrl: appFileUrl,
          payload,
          navigationTargets,
          database: openTempDatabase(),
        }),
      ).toEqual({
        ok: false,
        error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
      })
    }
  })

  // pins: the migrated schema (0013) genuinely holds the trail end to end
  it('lists recorded rows from the migrated database', () => {
    const database = openTempDatabase()
    const activity = createActivityRecorder({ database })
    activity.record({ kind: 'File', action: 'read', target: 'plan.csv', status: 'ok', ts: 42 })
    const result = handleActivityList({
      senderUrl: appFileUrl,
      payload: undefined,
      navigationTargets,
      database,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('activity list failed')
    expect(result.data.rows).toEqual([
      expect.objectContaining({ kind: 'File', action: 'read', target: 'plan.csv', status: 'ok' }),
    ])
    expect(result.data.counts).toEqual([{ kind: 'File', count: 1 }])
  })
})

describe('handleActivityExport', () => {
  // pins: trust and validation come before the dialog seam is touched
  it('rejects an untrusted sender and a malformed payload', async () => {
    const database = openTempDatabase()
    const saveExport = vi.fn(async () => ({ saved: true }))
    expect(
      await handleActivityExport({
        senderUrl: 'https://evil.example',
        payload: {},
        navigationTargets,
        database,
        saveExport,
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNTRUSTED_SENDER' } })
    expect(
      await handleActivityExport({
        senderUrl: appFileUrl,
        payload: { kind: 'Nope' },
        navigationTargets,
        database,
        saveExport,
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })
    expect(saveExport).not.toHaveBeenCalled()
  })

  // pins: the CSV handed to main's save seam carries rows and the fixed header
  it('builds the CSV and reports the saved count', async () => {
    const database = openTempDatabase()
    createActivityRecorder({ database }).record({
      kind: 'Settings',
      action: 'set',
      target: 'llm_base',
      status: 'saved',
      ts: 3,
    })
    let captured = ''
    const result = await handleActivityExport({
      senderUrl: appFileUrl,
      payload: undefined,
      navigationTargets,
      database,
      saveExport: async (csv) => {
        captured = csv
        return { saved: true, path: 'C:/chosen/activity.csv' }
      },
    })
    expect(result).toEqual({
      ok: true,
      data: { saved: true, path: 'C:/chosen/activity.csv', count: 1 },
    })
    expect(captured.split('\r\n')[0]).toBe('timestamp,kind,action,target,outcome,model/purpose')
    expect(captured).toContain(',Settings,set,llm_base,saved,')
  })

  // pins: a write failure (or a failing save seam) is a typed INTERNAL, never a throw
  it('answers INTERNAL when the save seam fails', async () => {
    const database = openTempDatabase()
    const result = await handleActivityExport({
      senderUrl: appFileUrl,
      payload: undefined,
      navigationTargets,
      database,
      saveExport: async () => {
        throw new Error('disk full')
      },
    })
    expect(result).toMatchObject({ ok: false, error: { code: 'INTERNAL' } })
  })

  // pins: a cancelled dialog is a successful call that saved nothing
  it('reports a cancelled save honestly', async () => {
    const database = openTempDatabase()
    const result = await handleActivityExport({
      senderUrl: appFileUrl,
      payload: undefined,
      navigationTargets,
      database,
      saveExport: async () => ({ saved: false }),
    })
    expect(result).toEqual({ ok: true, data: { saved: false, count: 0 } })
  })
})

describe('secret negative control through the IPC handlers', () => {
  const SECRET = 'PLANTED-AI-KEY-9c41'

  // pins: setting and deleting a secret records the name only, nowhere else
  it('keeps the planted secret value, hint and ciphertext out of table, search and CSV', async () => {
    const database = openTempDatabase()
    const activity = createActivityRecorder({ database })
    const secrets = secretStore()
    const set = handleSetSecret({
      senderUrl: appFileUrl,
      payload: { name: 'llm_key', value: SECRET },
      navigationTargets,
      secrets,
      activity,
    })
    expect(set.ok).toBe(true)
    expect(
      handleDeleteSecret({
        senderUrl: appFileUrl,
        payload: { name: 'llm_key' },
        navigationTargets,
        secrets,
        activity,
      }).ok,
    ).toBe(true)

    const table = database.sqlite
      .prepare('SELECT action, target, status FROM activity_events ORDER BY ts, rowid')
      .all() as { action: string; target: string; status: string }[]
    expect(table).toEqual([
      { action: 'secret-set', target: 'llm_key', status: 'saved' },
      { action: 'secret-delete', target: 'llm_key', status: 'deleted' },
    ])
    expect(JSON.stringify(table)).not.toContain(SECRET)
    const searched = handleActivityList({
      senderUrl: appFileUrl,
      payload: { search: SECRET },
      navigationTargets,
      database,
    })
    expect(searched.ok && searched.data.rows).toEqual([])
    let captured = ''
    await handleActivityExport({
      senderUrl: appFileUrl,
      payload: undefined,
      navigationTargets,
      database,
      saveExport: async (csv) => {
        captured = csv
        return { saved: true }
      },
    })
    expect(captured).not.toContain(SECRET)
    expect(captured).toContain('secret-set,llm_key,saved')
    expect(captured).toContain('secret-delete,llm_key,deleted')
  })
})

describe('recorder failure never fails the action', () => {
  // pins: a settings save still succeeds when recording throws behind it
  it('still saves the setting when the recorder throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const database = openTempDatabase()
    const throwing = {
      record: () => {
        throw new Error('recorder down')
      },
    }
    const result = handleSettingsSet({
      senderUrl: appFileUrl,
      payload: { key: 'llm_base', value: 'https://next.example/v1' },
      navigationTargets,
      database,
      activity: throwing,
    })
    expect(result.ok).toBe(true)
    // And with a working recorder, the llm_base value itself is never recorded.
    const recorded = handleSettingsSet({
      senderUrl: appFileUrl,
      payload: { key: 'llm_base', value: 'https://credentialed.example/v1' },
      navigationTargets,
      database,
      activity: createActivityRecorder({ database }),
    })
    expect(recorded.ok).toBe(true)
    expect(JSON.stringify(listActivityForExport(database.sqlite, {}))).not.toContain(
      'credentialed.example',
    )
  })

  // pins: the real (non-throwing) recorder against a missing table also cannot fail a save
  it('still saves the setting when the activity table is missing', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const database = openTempDatabase()
    database.sqlite.exec('DROP TABLE activity_events')
    const activity = createActivityRecorder({ database })
    const result = handleSettingsSet({
      senderUrl: appFileUrl,
      payload: { key: 'llm_base', value: 'https://other.example/v1' },
      navigationTargets,
      database,
      activity,
    })
    expect(result.ok).toBe(true)
  })

  // pins: a memory write through the gate survives a throwing recorder
  it('still writes the memory when the recorder throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const database = openTempDatabase()
    const gate = createMemoryGate({
      database,
      activity: {
        record: () => {
          throw new Error('recorder down')
        },
      },
    })
    const result = gate.request({
      op: 'remember',
      actor: 'agent',
      reason: 'the owner said so',
      kind: 'fact',
      content: 'likes tea',
    })
    expect(result.ok).toBe(true)
  })

  // pins: memory content and reason never reach the trail, by id and kind only
  it('records memory changes by id and kind only', () => {
    const database = openTempDatabase()
    const gate = createMemoryGate({
      database,
      activity: createActivityRecorder({ database }),
    })
    const remembered = gate.request({
      op: 'remember',
      actor: 'agent',
      reason: 'REASON-SENTINEL',
      kind: 'preference',
      content: 'MEMORY-CONTENT-SENTINEL',
    })
    expect(remembered.ok).toBe(true)
    if (!remembered.ok || !('id' in remembered.data)) throw new Error('expected one memory')
    const rows = listActivityForExport(database.sqlite, {})
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      kind: 'Memory',
      action: 'remember',
      target: remembered.data.id,
      detailCode: 'preference',
    })
    const csv = JSON.stringify(rows)
    expect(csv).not.toContain('MEMORY-CONTENT-SENTINEL')
    expect(csv).not.toContain('REASON-SENTINEL')
    const searched = handleActivityList({
      senderUrl: appFileUrl,
      payload: { search: 'MEMORY-CONTENT-SENTINEL' },
      navigationTargets,
      database,
    })
    expect(searched.ok && searched.data.rows).toEqual([])
  })
})
