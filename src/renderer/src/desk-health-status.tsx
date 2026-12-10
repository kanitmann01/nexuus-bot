import type { JSX } from 'react'
import { type DeskHealth, deskHealthText } from '../../shared/desk-health'

/**
 * The desk's health in the rail, beside the face. The face itself is
 * decorative and aria-hidden, so this line is where a blocked or unknown desk
 * becomes readable text; a healthy desk says nothing.
 */
export function DeskHealthStatus({ health }: { readonly health: DeskHealth }): JSX.Element | null {
  const text = deskHealthText(health)
  if (text === null) return null
  return (
    <p
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-desk-health={health.status}
      className="m-0 px-2.5 text-xs leading-relaxed text-[var(--muted)]"
    >
      {text}
    </p>
  )
}
