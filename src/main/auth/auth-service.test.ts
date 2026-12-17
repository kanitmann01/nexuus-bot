// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../database/database'
import { AuthError, createAuthService } from './auth-service'

const params = { cost: 1024, blockSize: 8, parallelization: 1, keyLength: 32 }
const directories: string[] = []
const opened: ReturnType<typeof openDatabase>[] = []

const setup = () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-auth-'))
  directories.push(directory)
  const database = openDatabase(directory)
  opened.push(database)
  const createdAt = new Date('2026-12-16T10:00:00.000Z')
  const auth = createAuthService({ database, params, now: () => createdAt })
  return { database, auth, now: createdAt }
}

afterEach(() => {
  for (const database of opened.splice(0)) database.close()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('local profile auth', () => {
  it('starts without a profile and unlocks after setup', async () => {
    const { auth } = setup()
    expect(auth.getState()).toEqual({ state: 'setup-required' })
    expect(await auth.setup('correct horse battery')).toEqual({ state: 'unlocked' })
    expect(auth.isUnlocked()).toBe(true)
    expect(auth.getState()).toEqual({ state: 'unlocked' })
  })

  it('stores only a salted verifier, never the passphrase', async () => {
    const { auth, database, now } = setup()
    const passphrase = 'correct horse battery'
    await auth.setup(passphrase)
    const row = database.sqlite.prepare('SELECT * FROM local_profile WHERE id = 1').get() as Record<
      string,
      unknown
    >
    expect(row.salt).not.toBe(passphrase)
    expect(row.verifier).not.toBe(passphrase)
    expect(JSON.stringify(row)).not.toContain(passphrase)
    expect(row.cost).toBe(params.cost)
    expect(row.block_size).toBe(params.blockSize)
    expect(row.parallelization).toBe(params.parallelization)
    expect(row.key_length).toBe(params.keyLength)
    expect(row.created_at).toBe(now.getTime())
  })

  it('refuses a second profile and leaves the first in place', async () => {
    const { auth } = setup()
    await auth.setup('first passphrase')
    await expect(auth.setup('second passphrase')).rejects.toMatchObject({
      code: 'PROFILE_EXISTS',
    })
    auth.logout()
    expect(await auth.login('first passphrase')).toEqual({ state: 'unlocked' })
    await expect(auth.login('second passphrase')).rejects.toBeInstanceOf(AuthError)
  })

  it('locks after logout and rejects a wrong passphrase with one generic error', async () => {
    const { auth } = setup()
    await auth.setup('correct horse battery')
    expect(auth.logout()).toEqual({ state: 'locked' })
    expect(auth.isUnlocked()).toBe(false)
    await expect(auth.login('wrong passphrase')).rejects.toMatchObject({
      code: 'AUTH_FAILED',
    })
    expect(auth.getState()).toEqual({ state: 'locked' })
    expect(await auth.login('correct horse battery')).toEqual({ state: 'unlocked' })
  })

  it('requires login again after a restart, because the session is memory only', async () => {
    const first = setup()
    await first.auth.setup('correct horse battery')
    const restarted = createAuthService({ database: first.database, params })
    expect(restarted.getState()).toEqual({ state: 'locked' })
    expect(restarted.isUnlocked()).toBe(false)
    expect(await restarted.login('correct horse battery')).toEqual({ state: 'unlocked' })
  })

  it('fails closed when the profile has no usable stored parameters', async () => {
    const { auth, database } = setup()
    await auth.setup('correct horse battery')
    database.sqlite.prepare('UPDATE local_profile SET cost = 3 WHERE id = 1').run()
    auth.logout()
    await expect(auth.login('correct horse battery')).rejects.toMatchObject({
      code: 'AUTH_FAILED',
    })
  })

  it('rejects login before setup and never unlocks on a missing profile', async () => {
    const { auth } = setup()
    await expect(auth.login('anything at all')).rejects.toMatchObject({ code: 'AUTH_FAILED' })
    expect(auth.isUnlocked()).toBe(false)
    expect(auth.logout()).toEqual({ state: 'setup-required' })
  })

  it('uses the production scrypt parameters successfully', async () => {
    const { database } = setup()
    const auth = createAuthService({ database })
    expect(await auth.setup('correct horse battery')).toEqual({ state: 'unlocked' })
    auth.logout()
    expect(await auth.login('correct horse battery')).toEqual({ state: 'unlocked' })
  })
})
