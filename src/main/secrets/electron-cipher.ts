import { safeStorage } from 'electron'
import type { SecretCipher } from './secrets'

/**
 * The production cipher: Electron safeStorage, backed by the OS keychain
 * (DPAPI on Windows, Keychain on macOS, libsecret/kwallet on Linux). Only usable
 * after `app.whenReady()`.
 */
export const electronSecretCipher: SecretCipher = {
  isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
  encryptString: (value) => safeStorage.encryptString(value),
  decryptString: (value) => safeStorage.decryptString(value),
}
