// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from './database/database'
import {
  ARRIVAL_COMPLETED_SETTING_KEY,
  CONNECTION_SKIPPED_SETTING_KEY,
  getSetting,
  setSetting,
} from './database/settings-repository'
import { guardIpcHandler, handleCompleteArrival, handleGetArrival } from './ipc'

const appFileUrl = 'file:///C:/app/out/renderer/index.html'
const navigationTargets = { appFileUrl, devServerUrl: undefined }

let directory: string
let database: DatabaseHandle
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'arrival-ipc-'))
  database = openDatabase(directory)
})
afterEach(() => {
  database.close()
  rmSync(directory, { recursive: true, force: true })
})

const input = (overrides: {
  senderUrl?: string | null
  payload?: unknown
  database?: DatabaseHandle | undefined
}): Parameters<typeof handleGetArrival>[0] => ({
  senderUrl: overrides.senderUrl === undefined ? appFileUrl : overrides.senderUrl,
  payload: overrides.payload,
  navigationTargets,
  database: 'database' in overrides ? overrides.database : database,
})

describe('arrival IPC', () => {
  it('refuses an untrusted sender for both reads and writes', () => {
    for (const handler of [handleGetArrival, handleCompleteArrival]) {
      expect(handler(input({ senderUrl: 'https://evil.example' }))).toEqual({
        ok: false,
        error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) },
      })
    }
  })

  it('refuses a payload the contract does not describe', () => {
    for (const handler of [handleGetArrival, handleCompleteArrival]) {
      expect(handler(input({ payload: { completed: true } }))).toEqual({
        ok: false,
        error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
      })
    }
  })

  it('answers INTERNAL when the metadata store is unavailable', () => {
    for (const handler of [handleGetArrival, handleCompleteArrival]) {
      expect(handler(input({ database: undefined }))).toEqual({
        ok: false,
        error: { code: 'INTERNAL', message: expect.any(String) },
      })
    }
  })

  it('reports a fresh profile incomplete and completed after entering the desk', () => {
    expect(handleGetArrival(input({}))).toEqual({ ok: true, data: { completed: false } })
    expect(handleCompleteArrival(input({}))).toEqual({ ok: true, data: { completed: true } })
    expect(handleGetArrival(input({}))).toEqual({ ok: true, data: { completed: true } })
  })

  it('keeps completion across a relaunch (database reopened)', () => {
    handleCompleteArrival(input({}))
    database.close()
    database = openDatabase(directory)

    expect(handleGetArrival(input({}))).toEqual({ ok: true, data: { completed: true } })
  })

  it('records a skipped connection alongside completion', () => {
    expect(handleCompleteArrival(input({ payload: { connectionSkipped: true } }))).toEqual({
      ok: true,
      data: { completed: true },
    })
    expect(getSetting(database, CONNECTION_SKIPPED_SETTING_KEY)).toBe('1')
    expect(getSetting(database, ARRIVAL_COMPLETED_SETTING_KEY)).toBe('true')
  })

  it('treats a corrupt stored marker as incomplete', () => {
    setSetting(database, ARRIVAL_COMPLETED_SETTING_KEY, 'garbage')

    expect(handleGetArrival(input({}))).toEqual({ ok: true, data: { completed: false } })
  })

  it('answers INTERNAL when the metadata store cannot be read or written', () => {
    const unreadable = {
      orm: {
        select: () => {
          throw new Error('disk gone')
        },
        insert: () => {
          throw new Error('disk gone')
        },
      },
    } as unknown as DatabaseHandle

    for (const handler of [handleGetArrival, handleCompleteArrival]) {
      expect(guardIpcHandler(() => handler(input({ database: unreadable })))).toEqual({
        ok: false,
        error: { code: 'INTERNAL', message: expect.any(String) },
      })
    }
  })
})
