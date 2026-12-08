// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

const safeStorage = vi.hoisted(() => ({
  isEncryptionAvailable: vi.fn(() => true),
  encryptString: vi.fn((value: string) => Buffer.from(`enc:${value}`)),
  decryptString: vi.fn((value: Buffer) => value.toString().replace('enc:', '')),
}))

vi.mock('electron', () => ({ safeStorage }))

import { electronSecretCipher } from './electron-cipher'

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
})
