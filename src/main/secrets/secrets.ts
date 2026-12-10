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
 * Fallback policy: a write fails with `SecretStorageUnavailableError` when
 * encryption is unavailable instead of falling back to plaintext. A read only
 * needs the cipher when a row exists: an absent secret is `null` even on a
 * machine without encryption, while an existing row that cannot be decrypted
 * raises `SecretReadError`. Deleting a secret still works because it needs no
 * key. Nothing is ever written to disk unencrypted.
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

/**
 * A stored secret exists but its plaintext could not be recovered: the OS
 * keychain refused the key or the ciphertext no longer decrypts. Distinct from
 * a missing secret (`null`) and from a failed write.
 */
export class SecretReadError extends Error {
  constructor() {
    super('The saved secret could not be read from secure storage.')
    this.name = 'SecretReadError'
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

/**
 * Returns the decrypted secret, or null when no secret has that name. The
 * cipher is only consulted for an existing row, so a fresh profile on a machine
 * without keychain encryption reports "no key" instead of a storage failure.
 */
export const getSecret = (
  database: SecretDatabase,
  cipher: SecretCipher,
  name: string,
): string | null => {
  const row = database.orm.select().from(secrets).where(eq(secrets.name, name)).get()
  if (!row) {
    return null
  }
  try {
    // A backend that throws instead of answering must still read as an
    // unreadable secret, not as an unknown connection error.
    if (!cipher.isEncryptionAvailable()) {
      throw new SecretReadError()
    }
    return decrypt(cipher, row.encryptedValue)
  } catch {
    throw new SecretReadError()
  }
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
