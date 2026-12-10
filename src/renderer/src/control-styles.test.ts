import { describe, expect, it } from 'vitest'
import { BUTTON } from './control-styles'

describe('shared control style', () => {
  // Pins: a literal colour or a numeric radius creeping back into a control.
  it('uses semantic design tokens for border, fill, radius and text', () => {
    expect(BUTTON).toMatch(/border-\[var\(--muted\)\]/)
    expect(BUTTON).toMatch(/bg-\[var\(--surface\)\]/)
    expect(BUTTON).toMatch(/rounded-\[var\(--r-field\)\]/)
    expect(BUTTON).toMatch(/text-\[var\(--text\)\]/)
    expect(BUTTON).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:rgb|hsl)a?\(/)
    expect(BUTTON).not.toMatch(/\brounded-(?:none|sm|md|lg|xl|2xl|3xl|full)\b/)
  })

  // Pins: a control that loses its hover, disabled or reduced-motion state.
  it('keeps hover, disabled and reduced-motion states', () => {
    expect(BUTTON).toMatch(/hover:border-\[var\(--accent\)\]/)
    expect(BUTTON).toMatch(/hover:bg-\[var\(--accent-tint\)\]/)
    expect(BUTTON).toMatch(/disabled:/)
    expect(BUTTON).toMatch(/motion-reduce:transition-none/)
  })
})
