// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from './database/database'
import { setSetting } from './database/settings-repository'
import { handleAiReadiness, handleSettingsList, handleSettingsSet } from './ipc'

const appFileUrl = 'file:///C:/app/out/renderer/index.html'
const navigationTargets = { appFileUrl, devServerUrl: undefined }
const secrets = { has: () => false }

let directory: string
let database: DatabaseHandle
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'settings-ipc-'))
  database = openDatabase(directory)
})
afterEach(() => {
  database.close()
  rmSync(directory, { recursive: true, force: true })
})

describe('settings IPC', () => {
  it('rejects an untrusted sender before reading', () => {
    expect(
      handleSettingsList({
        senderUrl: 'https://evil.example',
        payload: undefined,
        navigationTargets,
        database,
        secrets,
      }),
    ).toEqual({ ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } })
    expect(
      handleSettingsSet({
        senderUrl: 'https://evil.example',
        payload: { key: 'daily_cap', value: 1 },
        navigationTargets,
        database,
      }),
    ).toEqual({ ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } })
  })

  it('rejects a malformed set payload before writing', () => {
    expect(
      handleSettingsSet({
        senderUrl: appFileUrl,
        payload: { key: 'daily_cap' },
        navigationTargets,
        database,
      }),
    ).toEqual({ ok: false, error: { code: 'INVALID_PAYLOAD', message: expect.any(String) } })
  })

  it('lists the oracle surface and answers a saved change on the next read', () => {
    const before = handleSettingsList({
      senderUrl: appFileUrl,
      payload: undefined,
      navigationTargets,
      database,
      secrets,
    })
    expect(before.ok).toBe(true)
    if (!before.ok) throw new Error('list failed')
    expect(before.data).toHaveLength(48)
    expect(before.data).toContainEqual({ key: 'workbook_paused', kind: 'boolean', value: false })

    const saved = handleSettingsSet({
      senderUrl: appFileUrl,
      payload: { key: 'llm_base', value: 'https://next.example/v1' },
      navigationTargets,
      database,
    })
    expect(saved).toEqual({
      ok: true,
      data: expect.objectContaining({ key: 'llm_base', value: 'https://next.example/v1' }),
    })

    const after = handleSettingsList({
      senderUrl: appFileUrl,
      payload: undefined,
      navigationTargets,
      database,
      secrets,
    })
    expect(after.ok && after.data.find((entry) => entry.key === 'llm_base')?.value).toBe(
      'https://next.example/v1',
    )
  })

  it('refuses an unknown key and a secret key with a typed error', () => {
    for (const payload of [
      { key: 'not_a_setting', value: true },
      { key: 'llm_key', value: 'sk-plain' },
      { key: 'daily_cap', value: 2 },
    ]) {
      const result = handleSettingsSet({
        senderUrl: appFileUrl,
        payload,
        navigationTargets,
        database,
      })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.code).toBe('INVALID_PAYLOAD')
    }
  })

  it('refuses a key nothing reads and a value main cannot use', () => {
    for (const payload of [
      { key: 'excel_enabled', value: false },
      { key: 'llm_base', value: 'not a url' },
      { key: 'assistant_timeout_s', value: 'soon' },
      { key: 'llm_base', value: Number.POSITIVE_INFINITY },
    ]) {
      const result = handleSettingsSet({
        senderUrl: appFileUrl,
        payload,
        navigationTargets,
        database,
      })
      expect(result.ok, JSON.stringify(payload)).toBe(false)
      if (!result.ok) expect(result.error.code).toBe('INVALID_PAYLOAD')
    }
  })

  it('answers INTERNAL when the database is unavailable', () => {
    expect(
      handleSettingsList({
        senderUrl: appFileUrl,
        payload: undefined,
        navigationTargets,
        database: undefined,
        secrets,
      }),
    ).toEqual({ ok: false, error: { code: 'INTERNAL', message: expect.any(String) } })
  })
})

describe('AI readiness IPC', () => {
  const secrets = { get: () => null }

  it('rejects an untrusted sender', () => {
    expect(
      handleAiReadiness({
        senderUrl: 'https://evil.example',
        payload: undefined,
        navigationTargets,
        database,
        secrets,
      }),
    ).toEqual({ ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } })
  })

  it('answers from the same settings and secret the model client reads', () => {
    setSetting(database, 'llm_base', 'http://127.0.0.1:11434/v1')
    expect(
      handleAiReadiness({
        senderUrl: appFileUrl,
        payload: undefined,
        navigationTargets,
        database,
        secrets,
      }),
    ).toEqual({ ok: true, data: { status: 'ready' } })
  })

  it('refuses when the database is unavailable', () => {
    expect(
      handleAiReadiness({
        senderUrl: appFileUrl,
        payload: undefined,
        navigationTargets,
        database: undefined,
        secrets,
      }),
    ).toEqual({ ok: false, error: { code: 'INTERNAL', message: expect.any(String) } })
  })
})
