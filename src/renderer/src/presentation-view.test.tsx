import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type {
  PresentationDraft,
  PresentationEvidence,
  PresentationSelection,
} from '../../shared/presentation'
import { AgentsView } from './presentation-view'

const workbook = (index: number): PresentationEvidence => ({
  id: `evidence-${index}`,
  title: `Deal ${index}`,
  fileName: 'deals.csv',
  locator: `Record ${index}`,
  details: {
    type: 'workbook',
    stage: 'Review',
    close: '2026-12-20',
    amount: '2500.05',
    region: 'East',
  },
  excerpt: index === 1,
  sample: index === 1,
})
const rows = Array.from({ length: 5 }, (_, index) => workbook(index + 1))
const selection: PresentationSelection = {
  id: 'selection',
  capturedAt: Date.UTC(2026, 11, 10),
  groups: [
    { kind: 'workbook', items: rows, state: 'ready', available: 11 },
    { kind: 'calendar', items: [], state: 'missing', available: 0 },
  ],
}
const draft: PresentationDraft = {
  id: 'draft',
  capturedAt: selection.capturedAt,
  brief: { title: 'Decision', audience: 'Leadership', purpose: 'decision' },
  evidence: [workbook(1)],
  edits: { title: 'Decision', context: '', nextStep: 'Choose the renewal plan.' },
}
const load = vi.fn()
const build = vi.fn()
const review = vi.fn()
const exportPdf = vi.fn()
const discard = vi.fn()

beforeEach(() => {
  load.mockReset().mockResolvedValue({ ok: true, data: selection })
  build.mockReset().mockResolvedValue({ ok: true, data: draft })
  review.mockReset().mockResolvedValue({ ok: true, data: { approvalId: 'approved' } })
  exportPdf.mockReset().mockResolvedValue({ ok: true, data: { saved: false } })
  discard.mockReset().mockResolvedValue({ ok: true, data: { discarded: true } })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      loadPresentationEvidence: load,
      buildPresentationOutline: build,
      reviewPresentation: review,
      exportPresentation: exportPdf,
      discardPresentation: discard,
    },
  })
})

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const check = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name }))
const start = () => {
  const view = render(<AgentsView />)
  click('Open Presentation Builder')
  expect(screen.getByRole('heading', { name: 'Plan your briefing' })).toHaveFocus()
  fireEvent.change(screen.getByLabelText('Presentation title'), { target: { value: 'Decision' } })
  fireEvent.change(screen.getByLabelText('Audience'), { target: { value: 'Leadership' } })
  return view
}
const chooseEvidence = async () => {
  check('Workbook')
  check('Calendar')
  click('Find local evidence')
  await screen.findByRole('checkbox', { name: 'Deal 1' })
}
const buildDraft = async () => {
  await chooseEvidence()
  check('Deal 1')
  click('Build outline')
  return screen.findByRole('heading', { name: 'Review the briefing' })
}

it('uses explicit source selection, bounds selections and resets the old selection when kinds change', async () => {
  start()
  expect(load).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Find local evidence' })).toBeDisabled()
  await chooseEvidence()
  expect(load).toHaveBeenCalledWith({ kinds: ['workbook', 'calendar'] })
  expect(screen.getByText('Showing the first 5 of 11 records.')).toBeInTheDocument()
  expect(
    screen.getByText('No source file is connected. Check the source in Settings.'),
  ).toBeInTheDocument()
  expect(screen.getByText(/Sample data · Excerpt/u)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Build outline' })).toBeDisabled()
  for (let index = 1; index <= 4; index++) check(`Deal ${index}`)
  expect(screen.getByRole('checkbox', { name: 'Deal 5' })).toBeDisabled()
  check('Deal 1')
  expect(screen.getByRole('checkbox', { name: 'Deal 5' })).toBeEnabled()
  check('Calendar')
  expect(discard).toHaveBeenCalledWith({ selectionId: 'selection' })
  expect(screen.queryByRole('checkbox', { name: 'Deal 1' })).not.toBeInTheDocument()
})

it('previews one slide, keeps citation keyboard focus, cancels a save and requires review again after edits', async () => {
  const view = start()
  expect(await buildDraft()).toHaveFocus()
  expect(build).toHaveBeenCalledWith({
    selectionId: 'selection',
    evidenceIds: ['evidence-1'],
    title: 'Decision',
    audience: 'Leadership',
    purpose: 'decision',
  })
  const preview = screen.getByTitle(/Slide 1 preview:/)
  expect(preview).toHaveAttribute('sandbox', '')
  expect(preview).toHaveAttribute('srcdoc', expect.stringContaining('Choose the renewal plan.'))
  click('2. Workbook evidence')
  click('Source S1: Deal 1')
  expect(screen.getByRole('button', { name: '4. Source record' })).toHaveFocus()
  expect(
    within(screen.getByRole('list', { name: 'Sources' })).getByText(/deals.csv/u),
  ).toBeVisible()

  const save = screen.getByRole('button', { name: 'Save PDF locally' })
  const reviewLabel = 'I reviewed this version and its sources'
  expect(save).toBeDisabled()
  check(reviewLabel)
  click('Save PDF locally')
  expect(await screen.findByText('Save cancelled. No file was written.')).toHaveFocus()
  expect(review).toHaveBeenCalledWith({ draftId: 'draft', edits: draft.edits, reviewed: true })
  expect(exportPdf).toHaveBeenCalledWith({ approvalId: 'approved' })

  fireEvent.change(screen.getByLabelText('Slide title'), { target: { value: '' } })
  expect(screen.getByText(/Add a slide title/)).toBeInTheDocument()
  expect(save).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Slide title'), { target: { value: 'Edited briefing' } })
  fireEvent.change(screen.getByLabelText(/Opening context/), { target: { value: 'Owner context' } })
  fireEvent.change(screen.getByLabelText('Recommendation or next step'), {
    target: { value: 'Reserve the launch window.' },
  })
  expect(screen.getByRole('checkbox', { name: reviewLabel })).not.toBeChecked()
  expect(save).toBeDisabled()

  exportPdf.mockResolvedValueOnce({ ok: true, data: { saved: true, fileName: 'example.pdf' } })
  check(reviewLabel)
  click('Save PDF locally')
  await screen.findByText('Saved example.pdf to the folder you chose.')
  expect(review).toHaveBeenLastCalledWith({
    draftId: draft.id,
    edits: {
      title: 'Edited briefing',
      context: 'Owner context',
      nextStep: 'Reserve the launch window.',
    },
    reviewed: true,
  })
  click('Change audience or sources')
  expect(screen.getByRole('heading', { name: 'Plan your briefing' })).toHaveFocus()
  view.unmount()
  expect(discard).toHaveBeenCalledWith({ selectionId: 'selection' })
})

it('leads with the preview and moves between wording and the same slide without approving anything', async () => {
  start()
  await buildDraft()
  const preview = screen.getByRole('region', { name: 'Slide preview' })
  const editor = screen.getByRole('region', { name: 'Edit the outline' })
  expect(preview.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  click('2. Workbook evidence')
  const evidence = screen.getByRole('button', { name: '2. Workbook evidence' })
  expect(evidence).toHaveAttribute('aria-current', 'step')
  click('Edit wording')
  expect(within(editor).getByRole('heading', { name: 'Edit the outline' })).toHaveFocus()
  fireEvent.change(within(editor).getByLabelText('Recommendation or next step'), {
    target: { value: 'Agree on the next milestone.' },
  })
  click('Back to slide preview')
  const heading = within(preview).getByRole('heading', { name: 'Slide preview' })
  expect(heading).toHaveFocus()
  expect(evidence).toHaveAttribute('aria-current', 'step')
  click('1. Opening')
  expect(within(preview).getByTitle(/Slide 1 preview:/)).toHaveAttribute(
    'srcdoc',
    expect.stringContaining('Agree on the next milestone.'),
  )
  click('Go to slide preview')
  expect(heading).toHaveFocus()
  expect(screen.getByRole('button', { name: 'Save PDF locally' })).toBeDisabled()
  expect(review).not.toHaveBeenCalled()
})

it('names bridge errors and forgets a selection that arrived after leaving the view', async () => {
  const view = start()
  check('Workbook')
  load.mockRejectedValueOnce(new Error('private detail'))
  click('Find local evidence')
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The presentation tool is unavailable.',
  )
  expect(screen.getByRole('alert')).not.toHaveTextContent('private detail')
  let finish: (value: unknown) => void = () => {}
  load.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  click('Find local evidence')
  view.unmount()
  await act(async () => finish({ ok: true, data: selection }))
  await waitFor(() => expect(discard).toHaveBeenCalledWith({ selectionId: 'selection' }))
})
