/**
 * Shared look of the desk's standard surfaces and controls. Every value is a
 * semantic token from `index.css`, and each control keeps visible hover,
 * disabled and reduced-motion states.
 */
export const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'

export const FIELD =
  'rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-60'

export const BUTTON =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--muted)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] transition-colors motion-reduce:transition-none hover:border-[var(--text-2)] hover:bg-[var(--accent-tint)] disabled:cursor-not-allowed disabled:opacity-50'

export const BUTTON_SMALL =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--muted)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--text)] transition-colors motion-reduce:transition-none hover:border-[var(--text-2)] hover:bg-[var(--accent-tint)] disabled:cursor-not-allowed disabled:opacity-50'
