import {
  cloneElement,
  isValidElement,
  type JSX,
  type ReactElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'

export type TooltipSide = 'top' | 'bottom' | 'right'
export type TooltipAlign = 'start' | 'end'

export interface TooltipTriggerProps {
  title?: string | undefined
  'aria-describedby'?: string | undefined
  disabled?: boolean | undefined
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

interface Placement {
  readonly side: TooltipSide
  readonly offsetX: number
}

const VIEWPORT_MARGIN = 8

let activeTooltipId: string | null = null
const tooltipListeners = new Set<() => void>()

const notifyTooltipListeners = (): void => {
  for (const listener of tooltipListeners) listener()
}

const subscribeActiveTooltip = (listener: () => void): (() => void) => {
  tooltipListeners.add(listener)
  return () => tooltipListeners.delete(listener)
}

const getActiveTooltip = (): string | null => activeTooltipId

const activateTooltip = (id: string): void => {
  if (activeTooltipId === id) return
  activeTooltipId = id
  notifyTooltipListeners()
}

const deactivateTooltip = (id: string): void => {
  if (activeTooltipId !== id) return
  activeTooltipId = null
  notifyTooltipListeners()
}

/**
 * Token-only tooltip shown on hover and keyboard focus, dismissible with Escape,
 * with native `title` fallback while closed. Only one tooltip can be open at a
 * time across the app. Keeps the wrapped control's accessible name intact.
 */
export function Tooltip({
  content,
  side = 'top',
  align = 'start',
  className,
  children,
}: TooltipProps): JSX.Element {
  const tooltipId = useId()
  const activeId = useSyncExternalStore(subscribeActiveTooltip, getActiveTooltip)
  const visible = activeId === tooltipId && content.length > 0
  const [placement, setPlacement] = useState<Placement>({ side, offsetX: 0 })
  const wrapperRef = useRef<HTMLSpanElement>(null)
  const bubbleRef = useRef<HTMLSpanElement>(null)
  const triggerDisabled = isValidElement(children) && children.props.disabled === true

  useEffect(() => () => deactivateTooltip(tooltipId), [tooltipId])

  // A disabled control cannot keep focus, but not every browser fires blur when
  // the focused trigger becomes disabled, so close the tooltip explicitly.
  useEffect(() => {
    if (visible && triggerDisabled) deactivateTooltip(tooltipId)
  }, [visible, triggerDisabled, tooltipId])

  useLayoutEffect(() => {
    if (!visible) return
    const update = (): void => {
      const wrapper = wrapperRef.current
      const bubble = bubbleRef.current
      if (!wrapper || !bubble) return
      const triggerRect = wrapper.getBoundingClientRect()
      const bubbleRect = bubble.getBoundingClientRect()
      let resolvedSide = side
      if (side === 'top' && triggerRect.top < bubbleRect.height + VIEWPORT_MARGIN) {
        resolvedSide = 'bottom'
      } else if (
        side === 'bottom' &&
        window.innerHeight - triggerRect.bottom < bubbleRect.height + VIEWPORT_MARGIN
      ) {
        resolvedSide = 'top'
      }
      let offsetX = 0
      if (resolvedSide !== 'right') {
        // The measured rect already includes the margin from the previous
        // update. Subtract it first, or the clamp would alternate between
        // applied and reset on every scroll event (measured as no overflow).
        const marginRight = Number.parseFloat(bubble.style.marginRight) || 0
        const appliedX =
          marginRight === 0 ? Number.parseFloat(bubble.style.marginLeft) || 0 : -marginRight
        const left = bubbleRect.left - appliedX
        const right = bubbleRect.right - appliedX
        const overflowLeft = VIEWPORT_MARGIN - left
        const overflowRight = right - (window.innerWidth - VIEWPORT_MARGIN)
        if (overflowLeft > 0) offsetX = overflowLeft
        else if (overflowRight > 0) offsetX = -overflowRight
      }
      setPlacement((current) =>
        current.side === resolvedSide && current.offsetX === offsetX
          ? current
          : { side: resolvedSide, offsetX },
      )
    }
    update()
    window.addEventListener('resize', update)
    // Scroll does not bubble, so listen in the capture phase to catch any
    // scrolling ancestor and re-measure the bubble against the viewport.
    window.addEventListener('scroll', update, { capture: true, passive: true })
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, { capture: true })
    }
  }, [visible, side])

  useEffect(() => {
    if (!visible) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') deactivateTooltip(tooltipId)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [visible, tooltipId])

  const trigger = isValidElement(children)
    ? (() => {
        const existingDescribedBy = children.props['aria-describedby']
        const describedBy = visible
          ? existingDescribedBy
            ? `${existingDescribedBy} ${tooltipId}`
            : tooltipId
          : existingDescribedBy
        // Omit native `title` while the custom bubble is visible so Chromium
        // never draws an OS tooltip on top of it, keeping `title` as fallback when closed.
        const resolvedTitle = visible ? undefined : (children.props.title ?? (content || undefined))
        return cloneElement(children, {
          ...(resolvedTitle !== undefined ? { title: resolvedTitle } : { title: undefined }),
          ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        })
      })()
    : children

  const offsetStyle =
    placement.offsetX === 0 || placement.side === 'right'
      ? undefined
      : align === 'end'
        ? { marginRight: -placement.offsetX }
        : { marginLeft: placement.offsetX }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Tooltip wrapper observes hover and focus bubbling from its interactive trigger child.
    <span
      ref={wrapperRef}
      className={className ? `relative ${className}` : 'relative inline-flex'}
      onMouseEnter={() => {
        if (content) activateTooltip(tooltipId)
      }}
      onMouseLeave={() => deactivateTooltip(tooltipId)}
      onFocus={() => {
        if (content) activateTooltip(tooltipId)
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          deactivateTooltip(tooltipId)
        }
      }}
    >
      {trigger}
      {visible ? (
        <span
          id={tooltipId}
          ref={bubbleRef}
          role="tooltip"
          style={offsetStyle}
          className={`pointer-events-none absolute z-30 w-max max-w-[260px] whitespace-normal rounded-[var(--r-control)] border border-[var(--rule-strong)] bg-[var(--surface-3)] px-2.5 py-1.5 text-xs leading-snug font-normal text-[var(--text)] ${POSITION[placement.side][align]}`}
        >
          {content}
        </span>
      ) : null}
    </span>
  )
}

/** Keyboard-focusable decorative hint trigger wrapped in a Tooltip. */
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
        aria-label={label}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Focusable hint trigger surfaces tooltip via aria-describedby without adding a button role.
        tabIndex={0}
        className="-m-1.5 inline-flex cursor-help items-center rounded-[var(--r-inner)] p-1.5 text-[var(--muted)] transition-colors duration-[var(--dur)] motion-reduce:transition-none hover:text-[var(--text-2)]"
      >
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
          className="inline-block shrink-0 text-[var(--muted)]"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M12 10.5v6" />
          <path d="M12 7.5h.01" />
        </svg>
      </span>
    </Tooltip>
  )
}
