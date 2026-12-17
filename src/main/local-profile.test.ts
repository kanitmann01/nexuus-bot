// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from './database/database'
import { markArrivalCompleted, setSetting } from './database/settings-repository'
import { handleCompleteArrival, handleLocalProfile } from './ipc'
import { canRunBackgroundAi, readLocalProfile, saveLocalProfile } from './local-profile'

const dirs: string[] = []
const handles: DatabaseHandle[] = []
const open = (dir = mkdtempSync(join(tmpdir(), 'nexuus-profile-test-'))) => {
  if (!dirs.includes(dir)) dirs.push(dir)
  const database = openDatabase(dir)
  handles.push(database)
  return { database, dir }
}
afterEach(() => {
  for (const current of handles.splice(0)) current.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const navigationTargets = {
  appFileUrl: 'file:///app/out/renderer/index.html',
  devServerUrl: undefined,
}
const senderUrl = navigationTargets.appFileUrl

describe('the current OS user’s local desk', () => {
  it('keeps the label and choice private to this profile across relaunch, never inferring authentication', () => {
    const first = open()
    const second = open()
    expect(readLocalProfile(first.database)).toEqual({ name: '', backgroundAi: false })
    saveLocalProfile(first.database, { name: 'Fixture desk', backgroundAi: true })
    expect(canRunBackgroundAi(first.database)).toBe(false)
    expect(
      handleCompleteArrival({
        database: first.database,
        navigationTargets,
        senderUrl,
        payload: undefined,
      }).ok,
    ).toBe(true)
    expect(canRunBackgroundAi(first.database)).toBe(true)
    expect(readLocalProfile(open(first.dir).database)).toEqual({
      name: 'Fixture desk',
      backgroundAi: true,
    })
    expect(readLocalProfile(second.database)).toEqual({ name: '', backgroundAi: false })
  })

  it('keeps a newly skipped desk local-only without making existing profiles start over', () => {
    const { database } = open()
    const { database: existing } = open()
    markArrivalCompleted(existing)
    expect(
      handleCompleteArrival({ database, navigationTargets, senderUrl, payload: undefined }).ok,
    ).toBe(true)
    expect(readLocalProfile(database)).toEqual({ name: '', backgroundAi: false })
    expect(canRunBackgroundAi(database)).toBe(false)
    expect(canRunBackgroundAi(existing)).toBe(true)
  })

  it('does not treat a damaged profile record as consent', () => {
    const { database } = open()
    markArrivalCompleted(database)
    setSetting(database, 'local_profile_v1', '{"name":"broken","backgroundAi":"yes"}')
    expect(canRunBackgroundAi(database)).toBe(false)
  })

  it('trusts only the app renderer, normalizes names and rejects credential fields and control text', () => {
    const { database } = open()
    const base = { database, navigationTargets, senderUrl }
    const save = (payload: unknown) => handleLocalProfile({ ...base, operation: 'save', payload })
    expect(save({ name: 'Bad\nlabel', backgroundAi: true })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_PAYLOAD' },
    })
    expect(
      save({ name: 'Label', backgroundAi: false, password: 'SYNTHETIC-DO-NOT-SAVE' }),
    ).toMatchObject({
      ok: false,
      error: { code: 'INVALID_PAYLOAD' },
    })
    expect(
      handleLocalProfile({
        ...base,
        senderUrl: 'https://example.invalid/',
        operation: 'save',
        payload: { name: 'Cannot write', backgroundAi: true },
      }),
    ).toMatchObject({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER' },
    })
    expect(save({ name: '  Local desk  ', backgroundAi: false })).toEqual({
      ok: true,
      data: { name: 'Local desk', backgroundAi: false },
    })
    expect(handleLocalProfile({ ...base, operation: 'get', payload: undefined })).toEqual({
      ok: true,
      data: { name: 'Local desk', backgroundAi: false },
    })
  })
})
