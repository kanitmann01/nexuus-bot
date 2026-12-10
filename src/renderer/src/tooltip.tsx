import {
  cloneElement,
  isValidElement,
  type JSX,
  type ReactElement,
  useEffect,
  useId,
  useState,
} from 'react'

export type TooltipSide = 'top' | 'bottom' | 'right'
export type TooltipAlign = 'start' | 'end'

export interface TooltipTriggerProps {
  title?: string | undefined
  'aria-describedby'?: string | undefined
}

export interface TooltipProps {
  /** Tooltip text shown in the bubble and as native `title` fallback. */
  readonly content: string
  readonly side?: TooltipSide
  readonly align?: TooltipAlign
  readonly className?: string
  readonly children: ReactElement<TooltipTriggerProps>
}

const POSITION: Record<TooltipSide, Record<TooltipAlign, string>> = {
  top: {
    start: 'bottom-full left-0 mb-1.5',
    end: 'bottom-full right-0 mb-1.5',
  },
  bottom: {
    start: 'top-full left-0 mt-1.5',
    end: 'top-full right-0 mt-1.5',
  },
  right: {
    start: 'left-full top-1/2 ml-2 -translate-y-1/2',
    end: 'left-full top-1/2 ml-2 -translate-y-1/2',
  },
}

/** Decorative circle-i mark indicating a setting label has a hover/focus hint. */
export function HintMark({ className }: { readonly className?: string }): JSX.Element {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={
        className
          ? `inline-block shrink-0 text-[var(--muted)] ${className}`
          : 'inline-block shrink-0 text-[var(--muted)]'
      }
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 10.5v6" />
      <path d="M12 7.5h.01" />
    </svg>
  )
}

/**
 * Token-only tooltip shown on hover and keyboard focus, dismissible with Escape,
 * with native `title` fallback. Keeps the wrapped control's accessible name intact.
 */
export function Tooltip({
  content,
  side = 'top',
  align = 'start',
  className,
  children,
}: TooltipProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const tooltipId = useId()
  const visible = open && content.length > 0

  useEffect(() => {
    if (!visible) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [visible])

  const trigger = isValidElement(children)
    ? (() => {
        const existingDescribedBy = children.props['aria-describedby']
        const describedBy = visible
          ? existingDescribedBy
            ? `${existingDescribedBy} ${tooltipId}`
            : tooltipId
          : existingDescribedBy
        const resolvedTitle = children.props.title ?? (content || undefined)
        return cloneElement(children, {
          ...(resolvedTitle !== undefined ? { title: resolvedTitle } : {}),
          ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        })
      })()
    : children

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Tooltip wrapper observes hover and focus bubbling from its interactive trigger child.
    <span
      className={className ? `relative ${className}` : 'relative inline-flex'}
      onMouseEnter={() => {
        if (content) setOpen(true)
      }}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => {
        if (content) setOpen(true)
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setOpen(false)
        }
      }}
    >
      {trigger}
      {visible ? (
        <span
          id={tooltipId}
          role="tooltip"
          className={`pointer-events-none absolute z-30 w-max max-w-[260px] whitespace-normal rounded-[var(--r-control)] border border-[var(--rule-strong)] bg-[var(--surface-3)] px-2.5 py-1.5 text-xs leading-snug font-normal text-[var(--text)] opacity-100 transition-opacity duration-[var(--dur)] motion-reduce:transition-none ${POSITION[side][align]}`}
        >
          {content}
        </span>
      ) : null}
    </span>
  )
}

/** Keyboard-focusable decorative HintMark trigger wrapped in a Tooltip. */
export function HintTooltip({
  label,
  hint,
  side = 'top',
  align = 'start',
}: {
  readonly label: string
  readonly hint: string
  readonly side?: TooltipSide
  readonly align?: TooltipAlign
}): JSX.Element {
  return (
    <Tooltip content={hint} side={side} align={align}>
      <span
        role="img"
        aria-label="More information"
        data-hint-for={label}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Focusable hint trigger surfaces tooltip via aria-describedby without adding a button role.
        tabIndex={0}
        className="inline-flex cursor-help items-center rounded-[var(--r-inner)] text-[var(--muted)] transition-colors duration-[var(--dur)] motion-reduce:transition-none hover:text-[var(--text-2)]"
      >
        <HintMark />
      </span>
    </Tooltip>
  )
}
