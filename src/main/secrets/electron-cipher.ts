import { safeStorage } from 'electron'
import type { SecretCipher } from './secrets'

/**
 * Linux backends that do not use the OS keychain: `basic_text` falls back to a
 * hardcoded Chromium key, and `unknown` means the backend could not be
 * identified. Treat both as no encryption rather than silently weakening the
 * guarantee.
 */
const WEAK_LINUX_BACKENDS: ReadonlySet<string> = new Set(['basic_text', 'unknown'])

const isKeychainBacked = (): boolean =>
  process.platform !== 'linux' || !WEAK_LINUX_BACKENDS.has(safeStorage.getSelectedStorageBackend())

/**
 * The production cipher: Electron safeStorage, backed by the OS keychain
 * (DPAPI on Windows, Keychain on macOS, libsecret/kwallet on Linux). Only usable
 * after `app.whenReady()`.
 */
export const electronSecretCipher: SecretCipher = {
  isEncryptionAvailable: () => safeStorage.isEncryptionAvailable() && isKeychainBacked(),
  encryptString: (value) => safeStorage.encryptString(value),
  decryptString: (value) => safeStorage.decryptString(value),
}
