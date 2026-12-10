// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { openProviderConsole, providerConsoleUrl } from './provider-console'

describe('provider console links', () => {
  it('resolves a catalogue id to its https page', () => {
    expect(providerConsoleUrl('openai')).toBe('https://platform.openai.com/api-keys')
    expect(providerConsoleUrl('opencode')).toBe('https://opencode.ai/v2/docs/console/go/')
  })

  it('refuses an id outside the map', () => {
    expect(providerConsoleUrl('not-a-provider')).toBeNull()
    expect(providerConsoleUrl('__proto__')).toBeNull()
  })

  it('opens nothing when the id is refused', async () => {
    const openExternal = vi.fn(async () => {})
    await expect(
      openProviderConsole({ providerId: 'not-a-provider', openExternal }),
    ).resolves.toEqual({ opened: false })
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('opens the one page for a known id', async () => {
    const openExternal = vi.fn(async () => {})
    await expect(openProviderConsole({ providerId: 'groq', openExternal })).resolves.toEqual({
      opened: true,
    })
    expect(openExternal).toHaveBeenCalledWith('https://console.groq.com/keys')
  })
})
