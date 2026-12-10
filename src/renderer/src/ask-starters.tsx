import { type JSX, useEffect, useState } from 'react'
import type { Commitment } from '../../shared/commitment'
import type { WorkItem, WorkView } from '../../shared/work-view'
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

const ITEM_TEXT_LIMIT = 72

/** One line, short enough to read as a prompt rather than a paragraph. */
const itemText = (text: string): string => {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  const characters = [...collapsed]
  return characters.length > ITEM_TEXT_LIMIT
    ? `${characters.slice(0, ITEM_TEXT_LIMIT - 1).join('')}…`
    : collapsed
}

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
  items.flatMap((item) => {
    const text = question(item)
    return item.title.trim() ? [{ id: item.key, source, question: text }] : []
  })

const commitmentStarters = (commitments: readonly Commitment[]): StarterQuestion[] =>
  commitments.flatMap((commitment) => {
    if (commitment.status !== 'active') return []
    const text = itemText(commitment.text)
    return text
      ? [
          {
            id: `commitment:${commitment.id}`,
            source: 'commitment' as const,
            question: `What's next on ${quoted(text)}?`,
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
      (item) => `What does ${quoted(item.title)} need from me?`,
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
 * The starters for the current desk, refreshed when the Inbox changes. Reading
 * is skipped while `wanted` is false, so a conversation already under way does
 * no work and shows nothing.
 */
export function useStarterQuestions(wanted: boolean): StarterQuestion[] {
  const [starters, setStarters] = useState<StarterQuestion[]>([])
  useEffect(() => {
    if (!wanted) {
      setStarters([])
      return
    }
    let live = true
    const load = (): void => {
      void readStarters().then((next) => {
        if (live) setStarters(next)
      })
    }
    load()
    const unsubscribe = subscribeInboxChanged(load)
    return () => {
      live = false
      unsubscribe()
    }
  }, [wanted])
  return wanted ? starters : []
}

const STARTER =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface-2)] px-3 py-1.5 text-left text-sm text-[var(--text-2)] transition-colors motion-reduce:transition-none hover:border-[var(--muted)] hover:text-[var(--text)] focus-visible:border-[var(--focus)]'

/** Clickable prompts near the composer; one click sends the question. */
export function StarterQuestions({
  starters,
  onPick,
}: {
  starters: readonly StarterQuestion[]
  onPick: (question: string) => void
}): JSX.Element | null {
  if (starters.length === 0) return null
  return (
    <div className="mt-4 flex flex-col gap-2">
      <p className="m-0 text-xs font-semibold tracking-[0.08em] text-[var(--muted)] uppercase">
        On your desk now
      </p>
      <ul aria-label="Starter questions" className="m-0 flex list-none flex-wrap gap-2 p-0">
        {starters.map((starter) => (
          <li key={starter.id}>
            <button
              type="button"
              data-starter-source={starter.source}
              className={STARTER}
              onClick={() => onPick(starter.question)}
            >
              {starter.question}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
