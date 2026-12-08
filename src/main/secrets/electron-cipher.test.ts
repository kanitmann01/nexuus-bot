// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

const safeStorage = vi.hoisted(() => ({
  isEncryptionAvailable: vi.fn(() => true),
  getSelectedStorageBackend: vi.fn(() => 'gnome_libsecret'),
  encryptString: vi.fn((value: string) => Buffer.from(`enc:${value}`)),
  decryptString: vi.fn((value: Buffer) => value.toString().replace('enc:', '')),
}))

vi.mock('electron', () => ({ safeStorage }))

import { electronSecretCipher } from './electron-cipher'

/** Runs `run` as if the app were on `platform`, then restores the real one. */
const withPlatform = <T>(platform: NodeJS.Platform, run: () => T): T => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { ...original, value: platform })
  try {
    return run()
  } finally {
    if (original) {
      Object.defineProperty(process, 'platform', original)
    }
  }
}

describe('electronSecretCipher', () => {
  it('delegates the availability check to safeStorage', () => {
    expect(electronSecretCipher.isEncryptionAvailable()).toBe(true)

    safeStorage.isEncryptionAvailable.mockReturnValueOnce(false)
    expect(electronSecretCipher.isEncryptionAvailable()).toBe(false)
  })

  it('delegates encryption and decryption to safeStorage', () => {
    const encrypted = electronSecretCipher.encryptString('sk-test')

    expect(safeStorage.encryptString).toHaveBeenCalledWith('sk-test')
    expect(electronSecretCipher.decryptString(encrypted)).toBe('sk-test')
    expect(safeStorage.decryptString).toHaveBeenCalledWith(encrypted)
  })

  it.each(['basic_text', 'unknown'] as const)(
    'treats the weak Linux %s backend as unavailable',
    (backend) => {
      withPlatform('linux', () => {
        safeStorage.isEncryptionAvailable.mockReturnValueOnce(true)
        safeStorage.getSelectedStorageBackend.mockReturnValueOnce(backend)

        expect(electronSecretCipher.isEncryptionAvailable()).toBe(false)
      })
    },
  )

  it('keeps a keychain-backed Linux backend available', () => {
    withPlatform('linux', () => {
      safeStorage.isEncryptionAvailable.mockReturnValueOnce(true)
      safeStorage.getSelectedStorageBackend.mockReturnValueOnce('gnome_libsecret')

      expect(electronSecretCipher.isEncryptionAvailable()).toBe(true)
    })
  })

  it('delegates to isEncryptionAvailable on non-Linux platforms', () => {
    withPlatform('win32', () => {
      safeStorage.isEncryptionAvailable.mockReturnValueOnce(true)
      expect(electronSecretCipher.isEncryptionAvailable()).toBe(true)

      safeStorage.isEncryptionAvailable.mockReturnValueOnce(false)
      expect(electronSecretCipher.isEncryptionAvailable()).toBe(false)
    })
  })
})
