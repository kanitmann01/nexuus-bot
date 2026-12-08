import { eq } from 'drizzle-orm'
import type { DatabaseHandle } from '../database/database'
import { secrets } from '../database/schema'

/**
 * Named secrets kept as ciphertext in the local database.
 *
 * The cipher is Electron's safeStorage in production (see `electron-cipher.ts`),
 * which delegates the key material to the OS keychain. It is injected so the
 * store can be unit tested without a running Electron app.
 *
 * Fallback policy: when encryption is unavailable, reads and writes fail with
 * `SecretStorageUnavailableError` instead of falling back to plaintext. Deleting
 * a secret still works because it needs no key. Nothing is ever written to disk
 * unencrypted.
 */

export interface SecretCipher {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

/** Only the ORM is needed, so tests can pass a handle without a real file. */
export type SecretDatabase = Pick<DatabaseHandle, 'orm'>

export class SecretStorageUnavailableError extends Error {
  constructor() {
    super('Secret storage is unavailable on this machine.')
    this.name = 'SecretStorageUnavailableError'
  }
}

const requireEncryption = (cipher: SecretCipher): void => {
  if (!cipher.isEncryptionAvailable()) {
    throw new SecretStorageUnavailableError()
  }
}

const encrypt = (cipher: SecretCipher, value: string): string =>
  cipher.encryptString(value).toString('base64')

const decrypt = (cipher: SecretCipher, value: string): string =>
  cipher.decryptString(Buffer.from(value, 'base64'))

/** Creates or replaces a secret. Never writes the plaintext to the database. */
export const setSecret = (
  database: SecretDatabase,
  cipher: SecretCipher,
  name: string,
  value: string,
): void => {
  requireEncryption(cipher)

  const encryptedValue = encrypt(cipher, value)
  const updatedAt = new Date()

  database.orm
    .insert(secrets)
    .values({ name, encryptedValue, updatedAt })
    .onConflictDoUpdate({
      target: secrets.name,
      set: { encryptedValue, updatedAt },
    })
    .run()
}

/** Returns the decrypted secret, or null when no secret has that name. */
export const getSecret = (
  database: SecretDatabase,
  cipher: SecretCipher,
  name: string,
): string | null => {
  requireEncryption(cipher)

  const row = database.orm.select().from(secrets).where(eq(secrets.name, name)).get()
  return row ? decrypt(cipher, row.encryptedValue) : null
}

/**
 * Reports whether a secret exists without decrypting it. Needs no cipher, so a
 * machine without usable encryption can still tell the gate what is stored.
 */
export const hasSecret = (database: SecretDatabase, name: string): boolean =>
  database.orm.select({ name: secrets.name }).from(secrets).where(eq(secrets.name, name)).get() !==
  undefined

/** Removes a secret. Returns whether a row was actually deleted. */
export const deleteSecret = (database: SecretDatabase, name: string): boolean =>
  database.orm.delete(secrets).where(eq(secrets.name, name)).run().changes > 0

/** The operations the IPC layer exposes, bound to one database and cipher. */
export interface SecretStore {
  set(name: string, value: string): void
  get(name: string): string | null
  has(name: string): boolean
  delete(name: string): boolean
}

export const createSecretStore = (database: SecretDatabase, cipher: SecretCipher): SecretStore => ({
  set: (name, value) => setSecret(database, cipher, name, value),
  get: (name) => getSecret(database, cipher, name),
  has: (name) => hasSecret(database, name),
  delete: (name) => deleteSecret(database, name),
})
