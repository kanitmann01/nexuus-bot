/**
 * The shared look of an interactive control: a real border, a surface fill,
 * token radius and padding, and visible hover, disabled and reduced-motion
 * states. Every value is a semantic token from `index.css`.
 */
export const BUTTON =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--muted)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] transition-colors motion-reduce:transition-none hover:border-[var(--accent)] hover:bg-[var(--accent-tint)] disabled:cursor-not-allowed disabled:opacity-50'
