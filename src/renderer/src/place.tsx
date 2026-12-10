import type { JSX, ReactNode } from 'react'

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
    <section
      className="max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]"
      aria-live="polite"
    >
      <h2 className="mt-0 mb-2 text-base font-semibold">{title}</h2>
      <p className="m-0 text-sm leading-[1.6] text-[var(--text-2)]">{children}</p>
    </section>
  )
}
