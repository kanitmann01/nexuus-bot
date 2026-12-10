export type ThemeId = 'unkey' | 'coforge' | 'momentuum'

export interface ThemeOption {
  readonly id: ThemeId
  readonly name: string
  readonly note: string
}

export const THEME_KEY = 'nexuus.theme'
export const THEME_EVENT = 'nexuus:theme'
export const DEFAULT_THEME: ThemeId = 'unkey'

export const THEMES: readonly ThemeOption[] = [
  { id: 'unkey', name: 'Unkey', note: 'Dark, yellow-green' },
  { id: 'coforge', name: 'Coforge', note: 'Navy, coral' },
  { id: 'momentuum', name: 'Momentuum blue', note: 'Light, brand blue' },
]

/** True when a value is one of the theme ids the app ships. */
export function isThemeId(value: unknown): value is ThemeId {
  return THEMES.some((theme) => theme.id === value)
}

/**
 * Read the theme saved in this browser, or the default when none is saved.
 *
 * A stored id the app no longer ships and a storage that throws (private mode)
 * both read as the default.
 */
export function storedTheme(): ThemeId {
  try {
    const value = localStorage.getItem(THEME_KEY)
    return isThemeId(value) ? value : DEFAULT_THEME
  } catch {
    return DEFAULT_THEME
  }
}

/** The theme the document is wearing, falling back to the stored one. */
export function currentTheme(): ThemeId {
  const value = document.documentElement.dataset.theme
  return isThemeId(value) ? value : storedTheme()
}

/** Apply a theme to the document, persist it, and notify mounted pickers. */
export function applyTheme(id: ThemeId): void {
  document.documentElement.dataset.theme = id
  try {
    localStorage.setItem(THEME_KEY, id)
  } catch {
    // Storage can be unavailable in restricted contexts; the live theme still applies.
  }
  window.dispatchEvent(new CustomEvent<ThemeId>(THEME_EVENT, { detail: id }))
}
