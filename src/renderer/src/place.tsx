import type { JSX, ReactNode } from 'react'
import { CARD } from './control-styles'

/**
 * The plain, honest state a place shows when it has nothing behind it yet: no
 * connected source, or nothing recorded. One look for every place, so the
 * silence is the same voice everywhere.
 */
export function PlacePlaceholder({
  title,
  children,
}: {
  title: string
  children: ReactNode
}): JSX.Element {
  return (
    <section className={CARD} aria-live="polite">
      <h2 className="mt-0 mb-2 text-base font-semibold">{title}</h2>
      <p className="leading-body m-0 text-sm text-[var(--text-2)]">{children}</p>
    </section>
  )
}
