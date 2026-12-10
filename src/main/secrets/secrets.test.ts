// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { secrets } from '../database/schema'
import {
  createSecretStore,
  deleteSecret,
  getSecret,
  hasSecret,
  type SecretCipher,
  SecretReadError,
  SecretStorageUnavailableError,
  setSecret,
} from './secrets'

const XOR_KEY = 0x5a

const xor = (value: Buffer): Buffer => Buffer.from(value.map((byte) => byte ^ XOR_KEY))

/**
 * A stand-in for safeStorage that is reversible but never leaves the plaintext
 * visible, so the on-disk assertion below is meaningful.
 */
const xorCipher = (isAvailable: () => boolean = () => true): SecretCipher => ({
  isEncryptionAvailable: isAvailable,
  encryptString: (value) => xor(Buffer.from(value, 'utf8')),
  decryptString: (value) => xor(value).toString('utf8'),
})

const temporaryDirectories: string[] = []
const openHandles: DatabaseHandle[] = []

const freshDatabase = (): DatabaseHandle => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-secrets-'))
  temporaryDirectories.push(directory)
  const handle = openDatabase(directory)
  openHandles.push(handle)
  return handle
}

const directoryBytes = (directory: string): Buffer =>
  Buffer.concat(readdirSync(directory).map((file) => readFileSync(join(directory, file))))

afterEach(() => {
  for (const handle of openHandles.splice(0)) {
    handle.close()
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('secret store', () => {
  it('round-trips a secret through encrypt and decrypt', () => {
    const database = freshDatabase()
    const cipher = xorCipher()

    setSecret(database, cipher, 'openai', 'sk-first')

    expect(getSecret(database, cipher, 'openai')).toBe('sk-first')
  })

  it('replaces the ciphertext when the same name is set again', () => {
    const database = freshDatabase()
    const cipher = xorCipher()

    setSecret(database, cipher, 'openai', 'sk-first')
    const first = database.orm.select().from(secrets).all()
    setSecret(database, cipher, 'openai', 'sk-second')
    const second = database.orm.select().from(secrets).all()

    expect(second).toHaveLength(1)
    expect(second[0]?.encryptedValue).not.toBe(first[0]?.encryptedValue)
    expect(getSecret(database, cipher, 'openai')).toBe('sk-second')
  })

  it('returns null for a name that has no secret even when encryption is unavailable', () => {
    // A fresh profile on a machine without a keychain has no row to decrypt.
    const unavailable = xorCipher(() => false)
    expect(getSecret(freshDatabase(), unavailable, 'missing')).toBeNull()
  })

  it('reports whether a secret exists without decrypting it', () => {
    const database = freshDatabase()
    setSecret(database, xorCipher(), 'openai', 'sk-first')

    expect(hasSecret(database, 'openai')).toBe(true)
    expect(hasSecret(database, 'missing')).toBe(false)
  })

  it('deletes a secret and reports whether a row existed', () => {
    const database = freshDatabase()
    const cipher = xorCipher()
    setSecret(database, cipher, 'openai', 'sk-first')

    expect(deleteSecret(database, 'openai')).toBe(true)
    expect(deleteSecret(database, 'openai')).toBe(false)
    expect(getSecret(database, cipher, 'openai')).toBeNull()
  })

  it('keeps a secret readable after the database is closed and reopened', () => {
    const directory = mkdtempSync(join(tmpdir(), 'nexuus-secrets-'))
    temporaryDirectories.push(directory)
    const cipher = xorCipher()
    const plaintext = 'sk-survives-restart-42'

    const first = openDatabase(directory)
    setSecret(first, cipher, 'openai', plaintext)
    first.close()

    const second = openDatabase(directory)
    try {
      expect(hasSecret(second, 'openai')).toBe(true)
      expect(getSecret(second, cipher, 'openai')).toBe(plaintext)
      expect(directoryBytes(directory).toString('utf8')).not.toContain(plaintext)
    } finally {
      second.close()
    }
  })

  it('stores only ciphertext: the raw database files never contain the plaintext', () => {
    const database = freshDatabase()
    const cipher = xorCipher()
    const plaintext = 'sk-live-super-secret-value-42'
    const directory = dirname(database.sqlite.name)

    setSecret(database, cipher, 'openai', plaintext)

    const rows = database.orm.select().from(secrets).all()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.encryptedValue).not.toContain(plaintext)
    expect(Buffer.from(rows[0]?.encryptedValue ?? '', 'base64').toString('utf8')).not.toContain(
      plaintext,
    )

    const onDisk = directoryBytes(directory).toString('utf8')
    expect(onDisk).not.toContain(plaintext)
    expect(onDisk).not.toContain(Buffer.from(plaintext).toString('base64'))
  })

  it('refuses to store plaintext when encryption is unavailable', () => {
    const database = freshDatabase()
    const cipher = xorCipher(() => false)

    expect(() => setSecret(database, cipher, 'openai', 'sk-first')).toThrow(
      SecretStorageUnavailableError,
    )
    expect(database.orm.select().from(secrets).all()).toEqual([])
  })

  it('raises a distinct read error when a stored secret cannot be read', () => {
    const database = freshDatabase()
    setSecret(database, xorCipher(), 'openai', 'sk-first')
    const unavailable = xorCipher(() => false)
    const broken: SecretCipher = {
      ...xorCipher(),
      decryptString: () => {
        throw new Error('the keychain entry is gone')
      },
    }

    expect(() => getSecret(database, unavailable, 'openai')).toThrow(SecretReadError)
    expect(() => getSecret(database, broken, 'openai')).toThrow(SecretReadError)
  })

  it('still deletes when encryption is unavailable', () => {
    const database = freshDatabase()
    setSecret(database, xorCipher(), 'openai', 'sk-first')

    expect(deleteSecret(database, 'openai')).toBe(true)
  })

  it('binds the store facade to one database and cipher', () => {
    const database = freshDatabase()
    const store = createSecretStore(database, xorCipher())

    store.set('anthropic', 'sk-ant')
    expect(store.has('anthropic')).toBe(true)
    expect(store.get('anthropic')).toBe('sk-ant')
    expect(store.delete('anthropic')).toBe(true)
    expect(store.has('anthropic')).toBe(false)
    expect(store.get('anthropic')).toBeNull()
  })
})
