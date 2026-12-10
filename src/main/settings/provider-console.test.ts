// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import {
  isAllowedProviderConsoleUrl,
  openProviderConsole,
  providerConsoleUrl,
} from './provider-console'

describe('provider console links', () => {
  it('resolves a catalogue id to its allow-listed https page', () => {
    expect(providerConsoleUrl('openai')).toBe('https://platform.openai.com/api-keys')
    expect(providerConsoleUrl('opencode')).toBe('https://opencode.ai/v2/docs/console/go/')
  })

  it('refuses an id outside the map', () => {
    expect(providerConsoleUrl('not-a-provider')).toBeNull()
    expect(providerConsoleUrl('__proto__')).toBeNull()
  })

  it('refuses a URL outside the https host allowlist', () => {
    for (const url of [
      'http://platform.openai.com/api-keys',
      'https://evil.example/api-keys',
      'https://platform.openai.com.evil.example/api-keys',
      'javascript:alert(1)',
      'not a url',
    ]) {
      expect(isAllowedProviderConsoleUrl(url)).toBe(false)
    }
    expect(isAllowedProviderConsoleUrl('https://platform.openai.com/api-keys')).toBe(true)
  })

  it('opens nothing when the id is refused', async () => {
    const openExternal = vi.fn(async () => {})
    await expect(
      openProviderConsole({ providerId: 'not-a-provider', openExternal }),
    ).resolves.toEqual({ opened: false })
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('opens the one allow-listed page for a known id', async () => {
    const openExternal = vi.fn(async () => {})
    await expect(openProviderConsole({ providerId: 'groq', openExternal })).resolves.toEqual({
      opened: true,
    })
    expect(openExternal).toHaveBeenCalledWith('https://console.groq.com/keys')
  })
})
