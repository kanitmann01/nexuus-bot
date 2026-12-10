import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyTheme,
  currentTheme,
  DEFAULT_THEME,
  isThemeId,
  storedTheme,
  THEME_EVENT,
  THEME_KEY,
  THEMES,
} from './theme'
import { ThemePicker } from './theme-picker'

beforeEach(() => {
  localStorage.clear()
  delete document.documentElement.dataset.theme
})

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  delete document.documentElement.dataset.theme
})

describe('theme helpers', () => {
  it('ships the three expected themes with Unkey as the default', () => {
    expect(DEFAULT_THEME).toBe('unkey')
    expect(THEMES.map((t) => [t.id, t.name, t.note])).toEqual([
      ['unkey', 'Unkey', 'Dark, yellow-green'],
      ['coforge', 'Coforge', 'Navy, coral'],
      ['momentuum', 'Momentuum blue', 'Light, brand blue'],
    ])
  })

  it('validates theme ids with isThemeId', () => {
    expect(isThemeId('unkey')).toBe(true)
    expect(isThemeId('coforge')).toBe(true)
    expect(isThemeId('momentuum')).toBe(true)
    expect(isThemeId('dark')).toBe(false)
    expect(isThemeId(null)).toBe(false)
    expect(isThemeId(123)).toBe(false)
  })

  it('reads storedTheme with fallback on missing, invalid, or throwing storage', () => {
    expect(storedTheme()).toBe('unkey')

    localStorage.setItem(THEME_KEY, 'coforge')
    expect(storedTheme()).toBe('coforge')

    localStorage.setItem(THEME_KEY, 'retired-theme')
    expect(storedTheme()).toBe('unkey')

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked')
    })
    expect(storedTheme()).toBe('unkey')
  })

  it('resolves currentTheme from document dataset or falls back to storedTheme', () => {
    localStorage.setItem(THEME_KEY, 'momentuum')
    expect(currentTheme()).toBe('momentuum')

    document.documentElement.dataset.theme = 'unknown'
    expect(currentTheme()).toBe('momentuum')

    document.documentElement.dataset.theme = 'coforge'
    expect(currentTheme()).toBe('coforge')
  })

  it('applies a theme to dataset, localStorage, and window event even if storage throws', () => {
    const events: string[] = []
    const listener = (event: Event): void => {
      events.push((event as CustomEvent<string>).detail)
    }
    window.addEventListener(THEME_EVENT, listener)

    try {
      applyTheme('momentuum')
      expect(document.documentElement.dataset.theme).toBe('momentuum')
      expect(localStorage.getItem(THEME_KEY)).toBe('momentuum')
      expect(events).toEqual(['momentuum'])

      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('quota exceeded')
      })
      applyTheme('coforge')
      expect(document.documentElement.dataset.theme).toBe('coforge')
      expect(events).toEqual(['momentuum', 'coforge'])
    } finally {
      window.removeEventListener(THEME_EVENT, listener)
    }
  })
})

describe('ThemePicker', () => {
  it('switches between all three themes in tile mode and persists to localStorage', () => {
    render(<ThemePicker />)

    const group = screen.getByRole('radiogroup', { name: 'Theme' })
    const radios = within(group).getAllByRole('radio')
    expect(radios).toHaveLength(3)
    const [unkeyRadio, coforgeRadio, momentuumRadio] = radios as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ]
    expect(unkeyRadio).toHaveAttribute('aria-checked', 'true')
    expect(unkeyRadio).toHaveAttribute('tabindex', '0')
    expect(coforgeRadio).toHaveAttribute('tabindex', '-1')
    expect(momentuumRadio).toHaveAttribute('tabindex', '-1')

    expect(screen.getByText('Unkey')).toBeInTheDocument()
    expect(screen.getByText('Coforge')).toBeInTheDocument()
    expect(screen.getByText('Momentuum blue')).toBeInTheDocument()

    fireEvent.click(coforgeRadio)
    expect(document.documentElement.dataset.theme).toBe('coforge')
    expect(localStorage.getItem(THEME_KEY)).toBe('coforge')
    expect(coforgeRadio).toHaveAttribute('aria-checked', 'true')
    expect(coforgeRadio).toHaveAttribute('tabindex', '0')
    expect(unkeyRadio).toHaveAttribute('aria-checked', 'false')

    fireEvent.click(momentuumRadio)
    expect(document.documentElement.dataset.theme).toBe('momentuum')
    expect(localStorage.getItem(THEME_KEY)).toBe('momentuum')
    expect(momentuumRadio).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(unkeyRadio)
    expect(document.documentElement.dataset.theme).toBe('unkey')
    expect(localStorage.getItem(THEME_KEY)).toBe('unkey')
    expect(unkeyRadio).toHaveAttribute('aria-checked', 'true')
  })

  it('supports arrow-key navigation with wrapping and focus movement', () => {
    render(<ThemePicker compact />)

    const unkey = screen.getByRole('radio', { name: 'Unkey theme' })
    const coforge = screen.getByRole('radio', { name: 'Coforge theme' })
    const momentuum = screen.getByRole('radio', { name: 'Momentuum blue theme' })

    unkey.focus()
    fireEvent.keyDown(unkey, { key: 'a' })
    expect(unkey).toHaveAttribute('aria-checked', 'true')

    fireEvent.keyDown(unkey, { key: 'ArrowRight' })
    expect(coforge).toHaveAttribute('aria-checked', 'true')
    expect(coforge).toHaveFocus()
    expect(document.documentElement.dataset.theme).toBe('coforge')

    fireEvent.keyDown(coforge, { key: 'ArrowDown' })
    expect(momentuum).toHaveAttribute('aria-checked', 'true')
    expect(momentuum).toHaveFocus()

    fireEvent.keyDown(momentuum, { key: 'ArrowRight' })
    expect(unkey).toHaveAttribute('aria-checked', 'true')
    expect(unkey).toHaveFocus()

    fireEvent.keyDown(unkey, { key: 'ArrowLeft' })
    expect(momentuum).toHaveAttribute('aria-checked', 'true')
    expect(momentuum).toHaveFocus()

    fireEvent.keyDown(momentuum, { key: 'ArrowUp' })
    expect(coforge).toHaveAttribute('aria-checked', 'true')
    expect(coforge).toHaveFocus()
  })

  it('keeps compact and tile pickers synchronized and ignores invalid theme events', () => {
    render(
      <>
        <ThemePicker compact />
        <ThemePicker />
      </>,
    )

    const groups = screen.getAllByRole('radiogroup', { name: 'Theme' })
    expect(groups).toHaveLength(2)
    const [railGroup, settingsGroup] = groups as [HTMLElement, HTMLElement]
    const railCoforge = within(railGroup).getByRole('radio', { name: 'Coforge theme' })
    const settingsMomentuum = within(settingsGroup).getByRole('radio', { name: /Momentuum blue/ })

    fireEvent.click(railCoforge)
    expect(within(settingsGroup).getByRole('radio', { name: /Coforge/ })).toHaveAttribute(
      'aria-checked',
      'true',
    )

    fireEvent.click(settingsMomentuum)
    expect(within(railGroup).getByRole('radio', { name: 'Momentuum blue theme' })).toHaveAttribute(
      'aria-checked',
      'true',
    )

    act(() => {
      window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: 'invalid-theme' }))
    })
    expect(within(railGroup).getByRole('radio', { name: 'Momentuum blue theme' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
  })
})
