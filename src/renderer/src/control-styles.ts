/**
 * The shared look of an interactive control: a real border, a surface fill,
 * token radius and padding, and visible hover, disabled and reduced-motion
 * states. Every value is a semantic token from `index.css`.
 */
export const BUTTON =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] transition-colors motion-reduce:transition-none hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:opacity-50'
