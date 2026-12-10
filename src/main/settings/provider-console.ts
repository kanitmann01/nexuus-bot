/**
 * The provider console pages the app may open. Main owns this map: the
 * renderer sends a provider id, never a URL, so a compromised renderer cannot
 * turn the shell into a general-purpose launcher.
 */
const PROVIDER_CONSOLE_URLS: Readonly<Record<string, string>> = {
  openai: 'https://platform.openai.com/api-keys',
  'anthropic-compat': 'https://console.anthropic.com/settings/keys',
  openrouter: 'https://openrouter.ai/settings/keys',
  groq: 'https://console.groq.com/keys',
  together: 'https://api.together.ai/settings/api-keys',
  gemini: 'https://aistudio.google.com/app/apikey',
  deepseek: 'https://platform.deepseek.com/api_keys',
  mistral: 'https://console.mistral.ai/api-keys',
  opencode: 'https://opencode.ai/v2/docs/console/go/',
}

/** The only hosts a console page may live on, matching the map above. */
export const PROVIDER_CONSOLE_HOSTS: ReadonlySet<string> = new Set([
  'platform.openai.com',
  'console.anthropic.com',
  'openrouter.ai',
  'console.groq.com',
  'api.together.ai',
  'aistudio.google.com',
  'platform.deepseek.com',
  'console.mistral.ai',
  'opencode.ai',
])

/** Only an allow-listed https page may ever reach the shell. */
export const isAllowedProviderConsoleUrl = (raw: string): boolean => {
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' && PROVIDER_CONSOLE_HOSTS.has(url.hostname)
  } catch {
    return false
  }
}

/** The allow-listed console page for one provider id, or null when none is. */
export const providerConsoleUrl = (providerId: string): string | null => {
  if (!Object.hasOwn(PROVIDER_CONSOLE_URLS, providerId)) return null
  const url = PROVIDER_CONSOLE_URLS[providerId]
  return url !== undefined && isAllowedProviderConsoleUrl(url) ? url : null
}

/** Opens one provider's console page; a refusal reports false and opens nothing. */
export const openProviderConsole = async (input: {
  readonly providerId: string
  readonly openExternal: (url: string) => Promise<void>
}): Promise<{ readonly opened: boolean }> => {
  const url = providerConsoleUrl(input.providerId)
  if (url === null) return { opened: false }
  await input.openExternal(url)
  return { opened: true }
}
