import { type JSX, useEffect, useRef, useState } from 'react'
import type { Commitment } from '../../shared/commitment'
import type { WorkItem, WorkView } from '../../shared/work-view'
import { BUTTON } from './control-styles'
import { subscribeInboxChanged } from './inbox-refresh'

/** How many starters the Ask composer offers at once. */
export const MAX_STARTERS = 3

export type StarterSource = 'workbook' | 'inbox' | 'commitment'

export interface StarterQuestion {
  /** Stable across reads: the source record's own identity. */
  id: string
  source: StarterSource
  question: string
}

/** One line: whitespace folded, the text itself kept whole for the model and the tooltip. */
const itemText = (text: string): string => text.replace(/\s+/g, ' ').trim()

const quoted = (text: string): string => `"${itemText(text)}"`

/** The workbook's own text, without the row id the combined view prefixes it with. */
const workbookText = (item: WorkItem): string => {
  const parts = item.title.split(' · ')
  return parts.length > 1 ? parts.slice(1).join(' · ') : item.title
}

const workbookQuestion = (item: WorkItem): string => {
  const text = workbookText(item)
  if (item.detail.startsWith('Added')) return `What's new with ${quoted(text)}?`
  if (item.detail.startsWith('Removed')) return `What happened to ${quoted(text)}?`
  return `What changed with ${quoted(text)}?`
}

const fromItems = (
  items: readonly WorkItem[],
  source: StarterSource,
  question: (item: WorkItem) => string,
): StarterQuestion[] =>
  items.flatMap((item) =>
    item.title.trim() ? [{ id: item.key, source, question: question(item) }] : [],
  )

const commitmentStarters = (commitments: readonly Commitment[]): StarterQuestion[] =>
  commitments.flatMap((commitment) => {
    if (commitment.status !== 'active') return []
    const text = itemText(commitment.text)
    return text
      ? [
          {
            id: `commitment:${commitment.id}`,
            source: 'commitment' as const,
            question: `${quoted(text)} - what's next?`,
          },
        ]
      : []
  })

/**
 * Starter prompts from what is actually on the desk, one source at a time so a
 * single busy source cannot crowd out the others. Nothing on the desk means no
 * starters - never a generic suggestion.
 */
export function deriveStarterQuestions(
  view: WorkView | null,
  commitments: readonly Commitment[],
): StarterQuestion[] {
  const items = view?.items ?? []
  const groups = [
    fromItems(
      items.filter((item) => item.source === 'workbook'),
      'workbook',
      workbookQuestion,
    ),
    fromItems(
      items.filter((item) => item.source === 'mail'),
      'inbox',
      // Quote first: a subject may be a phrase or a whole sentence, and both read naturally.
      (item) => `${quoted(item.title)} - what should I do about it?`,
    ),
    commitmentStarters(commitments),
  ]
  const starters: StarterQuestion[] = []
  for (let index = 0; starters.length < MAX_STARTERS; index += 1) {
    const round = groups.flatMap((group) => group[index] ?? [])
    if (round.length === 0) break
    for (const starter of round) {
      if (starters.length >= MAX_STARTERS) break
      if (!starters.some((seen) => seen.question === starter.question)) starters.push(starter)
    }
  }
  return starters
}

const briefIsReading = (): boolean =>
  document.querySelector('[data-brief-state]')?.getAttribute('data-brief-state') === 'loading'

/**
 * Runs `read` once the opening brief has settled. The brief's read saves a
 * workbook snapshot, so a starter read that ran beside it could see an empty
 * delta on the very first look. With no brief on the page there is nothing to
 * wait for.
 */
export function afterBriefReads(read: () => void): () => void {
  if (!briefIsReading()) {
    read()
    return () => {}
  }
  const observer = new MutationObserver(() => {
    if (briefIsReading()) return
    observer.disconnect()
    read()
  })
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['data-brief-state'],
  })
  return () => observer.disconnect()
}

/**
 * Reads the combined desk view and the commitments. Both are read-only; a
 * failed read contributes nothing rather than made-up starters.
 */
async function readStarters(): Promise<StarterQuestion[]> {
  const desk = window.desk
  const [view, commitments] = await Promise.all([
    typeof desk?.getWorkView === 'function' ? desk.getWorkView().catch(() => null) : null,
    typeof desk?.listCommitments === 'function' ? desk.listCommitments().catch(() => null) : null,
  ])
  return deriveStarterQuestions(
    view?.ok ? view.data : null,
    commitments?.ok ? commitments.data : [],
  )
}

/**
 * The starters for the current desk, refreshed when the Inbox or Mail changes.
 * Reading is skipped while `wanted` is false, so a conversation already under
 * way does no work and shows nothing.
 */
export function useStarterQuestions(wanted: boolean): StarterQuestion[] {
  const [starters, setStarters] = useState<StarterQuestion[]>([])
  useEffect(() => {
    if (!wanted) {
      setStarters([])
      return
    }
    let live = true
    let cancelOrder = (): void => {}
    const load = (): void => {
      cancelOrder()
      cancelOrder = afterBriefReads(() => {
        void readStarters()
          .then((next) => {
            if (live) setStarters(next)
          })
          .catch(() => {
            if (live) setStarters([])
          })
      })
    }
    load()
    const offInbox = subscribeInboxChanged(load)
    const offMail = window.desk?.onMailChanged?.(load) ?? (() => {})
    return () => {
      live = false
      cancelOrder()
      offInbox()
      offMail()
    }
  }, [wanted])
  return wanted ? starters : []
}

const STARTER = `${BUTTON} max-w-full text-left`

/** A rectangle in viewport coordinates; a DOMRect satisfies it. */
interface Box {
  top: number
  right: number
  bottom: number
  left: number
}

const SCROLLS = /(auto|scroll|overlay)/

/** The nearest ancestor that scrolls, or the document's own scroller. */
function scrollingAncestor(from: HTMLElement): HTMLElement | null {
  for (let node = from.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node)
    if (SCROLLS.test(style.overflowY) || SCROLLS.test(style.overflowX)) return node
  }
  const root = document.scrollingElement
  return root instanceof HTMLElement ? root : null
}

/** The client area a scroll container shows, in viewport coordinates. */
function clientBox(view: HTMLElement): Box {
  if (view === document.scrollingElement) {
    return { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight }
  }
  const rect = view.getBoundingClientRect()
  const left = rect.left + view.clientLeft
  const top = rect.top + view.clientTop
  return { top, left, right: left + view.clientWidth, bottom: top + view.clientHeight }
}

/** The smallest scroll that brings `target` inside `box`; zero on an axis already visible. */
export function minimalScroll(target: Box, box: Box): { top: number; left: number } {
  const axis = (start: number, end: number, min: number, max: number): number => {
    if (start < min) return start - min
    if (end > max) return end - max
    return 0
  }
  return {
    top: axis(target.top, target.bottom, box.top, box.bottom),
    left: axis(target.left, target.right, box.left, box.right),
  }
}

/**
 * Brings `target` into its scroll container by the smallest amount. It deliberately
 * avoids scrollIntoView: that also moves Chromium's sequential focus navigation
 * starting point, so the next Tab from the top of the window resumes at the target
 * instead of the first control.
 */
export function nudgeIntoView(target: HTMLElement): void {
  const view = scrollingAncestor(target)
  if (!view) return
  const delta = minimalScroll(target.getBoundingClientRect(), clientBox(view))
  if (delta.top === 0 && delta.left === 0) return
  view.scrollTop += delta.top
  view.scrollLeft += delta.left
}

/** Clickable prompts near the composer; one click sends the question. */
export function StarterQuestions({
  starters,
  onPick,
  revealInDrawer,
}: {
  starters: readonly StarterQuestion[]
  onPick: (question: string) => void
  revealInDrawer: boolean
}): JSX.Element | null {
  const listRef = useRef<HTMLUListElement | null>(null)
  const hasStarters = starters.length > 0
  // Only the explicitly opened drawer should reveal its starters automatically.
  // Inline suggestions must not move the Desk when local results arrive or resize.
  useEffect(() => {
    if (!hasStarters || !revealInDrawer) return
    const list = listRef.current
    if (!list) return
    const ensureVisible = (): void => {
      nudgeIntoView(list)
    }
    ensureVisible()
    window.addEventListener('resize', ensureVisible)
    return () => window.removeEventListener('resize', ensureVisible)
  }, [hasStarters, revealInDrawer])
  if (!hasStarters) return null
  return (
    <div className="mt-4 flex flex-col gap-2">
      <h2 className="type-caps m-0 text-xs font-semibold text-[var(--muted)] uppercase">
        On your desk now
      </h2>
      <ul
        ref={listRef}
        aria-label="Starter questions"
        className="m-0 flex list-none flex-wrap gap-2 p-0"
      >
        {starters.map((starter) => (
          <li key={starter.id} className="max-w-full">
            <button
              type="button"
              data-starter-source={starter.source}
              className={STARTER}
              onClick={() => onPick(starter.question)}
            >
              <span title={starter.question} className="line-clamp-2 break-words">
                {starter.question}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
