import {
  PRESENTATION_PURPOSE_LABELS,
  type PresentationDraft,
  type PresentationEdits,
  type PresentationEvidence,
  type PresentationPurpose,
} from './presentation'

export interface CitedEvidence extends PresentationEvidence {
  citation: number
}

export type PresentationSlide =
  | { role: 'opening'; title: string }
  | { role: 'workbook'; title: string; items: CitedEvidence[] }
  | { role: 'calendar'; title: string; items: CitedEvidence[] }
  | { role: 'next-step'; title: string }
  | { role: 'sources'; title: string; items: CitedEvidence[] }

export interface PresentationDeck {
  title: string
  audience: string
  purpose: string
  context: string
  nextStep: string
  sample: boolean
  capturedAt: number
  slides: PresentationSlide[]
}

const FRAME: Record<PresentationPurpose, { nextTitle: string; nextStep: string }> = {
  decision: {
    nextTitle: 'Decision to make',
    nextStep: 'Agree which item to prioritize and name the person who owns the next step.',
  },
  status: {
    nextTitle: 'What to carry forward',
    nextStep: 'Confirm what changed and which item needs an update before the next review.',
  },
  'working-session': {
    nextTitle: 'Work for this session',
    nextStep: 'Use the evidence to choose the first issue to resolve together.',
  },
}

export const initialPresentationEdits = (
  title: string,
  purpose: PresentationPurpose,
): PresentationEdits => ({
  title,
  context: '',
  nextStep: FRAME[purpose].nextStep,
})

// A long record gets horizontal room, not clipped or tiny text. Keep ordinary
// cards together; use two pairs when a second row could overflow a 16:9 page.
const largeEvidence = (item: CitedEvidence): boolean => {
  const detail = item.details
  return (
    item.title.length > 58 ||
    (detail.type === 'workbook' &&
      [detail.amount, detail.stage, detail.region, detail.close].some(
        (value) => (value?.length ?? 0) > 23,
      ))
  )
}

const paginated = (
  items: CitedEvidence[],
  role: 'workbook' | 'calendar' | 'sources',
  title: string,
): PresentationSlide[] => {
  if (items.length === 0) return []
  const dense = items.some(
    (item) =>
      largeEvidence(item) ||
      (role === 'sources' && item.fileName.length + item.locator.length > 85),
  )
  return dense && items.length > 2
    ? [
        { role, title: `${title} · 1 of 2`, items: items.slice(0, 2) },
        { role, title: `${title} · 2 of 2`, items: items.slice(2) },
      ]
    : [{ role, title, items }]
}

/**
 * The same deterministic composition powers review and export. The owner edits
 * framing and proposed next step, never the snapshot's factual fields.
 */
export const composePresentationDeck = (
  draft: PresentationDraft,
  edits: PresentationEdits,
): PresentationDeck => {
  const items = draft.evidence.map((item, index) => ({ ...item, citation: index + 1 }))
  const workbook = items.filter((item) => item.details.type === 'workbook')
  const calendar = items.filter((item) => item.details.type === 'calendar')
  const slides: PresentationSlide[] = [
    { role: 'opening', title: edits.title },
    ...paginated(workbook, 'workbook', 'Workbook evidence'),
    ...paginated(calendar, 'calendar', 'Calendar evidence'),
    { role: 'next-step', title: FRAME[draft.brief.purpose].nextTitle },
    ...paginated(items, 'sources', 'Source record'),
  ]
  return {
    title: edits.title,
    audience: draft.brief.audience,
    purpose: PRESENTATION_PURPOSE_LABELS[draft.brief.purpose],
    context: edits.context,
    nextStep: edits.nextStep,
    sample: items.some((item) => item.sample),
    capturedAt: draft.capturedAt,
    slides,
  }
}
