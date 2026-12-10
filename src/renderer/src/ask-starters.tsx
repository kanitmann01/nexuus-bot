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

/** Clickable prompts near the composer; one click sends the question. */
export function StarterQuestions({
  starters,
  onPick,
}: {
  starters: readonly StarterQuestion[]
  onPick: (question: string) => void
}): JSX.Element | null {
  const listRef = useRef<HTMLUListElement | null>(null)
  const hasStarters = starters.length > 0
  // At the minimum window the desk pushes the composer below the fold; nudge the
  // list into view by the smallest amount, and again if the window is resized.
  useEffect(() => {
    if (!hasStarters) return
    const list = listRef.current
    if (!list) return
    const ensureVisible = (): void => {
      const rect = list.getBoundingClientRect()
      if (rect.top >= 0 && rect.bottom <= window.innerHeight) return
      if (typeof list.scrollIntoView === 'function')
        list.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    ensureVisible()
    window.addEventListener('resize', ensureVisible)
    return () => window.removeEventListener('resize', ensureVisible)
  }, [hasStarters])
  if (!hasStarters) return null
  return (
    <div className="mt-4 flex flex-col gap-2">
      <h2 className="m-0 text-xs font-semibold tracking-[0.08em] text-[var(--muted)] uppercase">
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
