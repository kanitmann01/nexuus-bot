import { type JSX, type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { applyTheme, currentTheme, isThemeId, THEME_EVENT, THEMES, type ThemeId } from './theme'

interface ThemePickerProps {
  compact?: boolean
}

/**
 * The current theme and a setter that applies it.
 *
 * Follows the nexuus:theme window event so every mounted picker and any
 * other control that applies a theme stays in step.
 */
export function useTheme(): [ThemeId, (id: ThemeId) => void] {
  const [theme, setTheme] = useState<ThemeId>(() => currentTheme())

  useEffect(() => {
    const onChange = (event: Event): void => {
      const next = (event as CustomEvent<unknown>).detail
      if (isThemeId(next)) setTheme(next)
    }
    window.addEventListener(THEME_EVENT, onChange)
    return () => window.removeEventListener(THEME_EVENT, onChange)
  }, [])

  return [
    theme,
    (id: ThemeId) => {
      applyTheme(id)
      setTheme(id)
    },
  ]
}

/**
 * The theme control: 3-column tiles in Settings, a compact strip of swatches in the rail.
 *
 * One radio group in both sizes: arrow keys move and wrap, and only the
 * selected option is in the tab order.
 */
export function ThemePicker({ compact = false }: ThemePickerProps): JSX.Element {
  const [theme, choose] = useTheme()
  const refs = useRef<Array<HTMLButtonElement | null>>([])

  const onKey = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0
    if (step === 0) return
    event.preventDefault()
    const next = (index + step + THEMES.length) % THEMES.length
    const nextTheme = THEMES[next]
    if (!nextTheme) return
    choose(nextTheme.id)
    refs.current[next]?.focus()
  }

  return (
    <div className={compact ? 'theme-strip' : 'theme-tiles'} role="radiogroup" aria-label="Theme">
      {THEMES.map((option, index) => {
        const selected = option.id === theme
        return (
          // biome-ignore lint/a11y/useSemanticElements: custom swatch and tile buttons implement a roving-tabindex radiogroup without native radio chrome.
          <button
            key={option.id}
            ref={(node) => {
              refs.current[index] = node
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={compact ? `${option.name} theme` : undefined}
            title={compact ? option.name : undefined}
            tabIndex={selected ? 0 : -1}
            className={compact ? 'theme-dot' : 'theme-tile'}
            data-theme-option={option.id}
            onClick={() => choose(option.id)}
            onKeyDown={(event) => onKey(event, index)}
          >
            <span className="theme-swatch" data-theme-preview={option.id} aria-hidden="true">
              <span className="theme-swatch-accent" />
            </span>
            {compact ? null : (
              <span className="theme-tile-text">
                <span className="theme-tile-name">{option.name}</span>
                <span className="theme-tile-note">{option.note}</span>
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
