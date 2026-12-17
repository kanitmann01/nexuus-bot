import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type {
  PresentationDraft,
  PresentationEvidence,
  PresentationSelection,
  SavedPresentationDraft,
} from '../../shared/presentation'
import { AgentsView } from './agents-view'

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
const getSavedDraft = vi.fn()
const saveLocalDraft = vi.fn()
const discardLocalDraft = vi.fn()

const wordingDraft: SavedPresentationDraft = {
  version: 1,
  revision: '2bef21d1-5df7-4254-8202-56cf0d7a12a9',
  wording: {
    title: 'Saved fictional decision',
    audience: 'Product team',
    purpose: 'status',
    context: 'Owner wording for the review',
  },
}

beforeEach(() => {
  load.mockReset().mockResolvedValue({ ok: true, data: selection })
  build.mockReset().mockResolvedValue({ ok: true, data: draft })
  review.mockReset().mockResolvedValue({ ok: true, data: { approvalId: 'approved' } })
  exportPdf.mockReset().mockResolvedValue({ ok: true, data: { saved: false } })
  discard.mockReset().mockResolvedValue({ ok: true, data: { discarded: true } })
  getSavedDraft.mockReset().mockResolvedValue({ ok: true, data: null })
  saveLocalDraft.mockReset().mockResolvedValue({ ok: true, data: wordingDraft })
  discardLocalDraft.mockReset().mockResolvedValue({ ok: true, data: { discarded: true } })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      loadPresentationEvidence: load,
      buildPresentationOutline: build,
      reviewPresentation: review,
      exportPresentation: exportPdf,
      discardPresentation: discard,
      getSavedPresentationDraft: getSavedDraft,
      savePresentationDraft: saveLocalDraft,
      discardSavedPresentationDraft: discardLocalDraft,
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

  fireEvent.change(screen.getByLabelText('Opening slide title'), { target: { value: '' } })
  expect(screen.getByText(/Add a slide title/)).toBeInTheDocument()
  expect(save).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Opening slide title'), {
    target: { value: 'Edited briefing' },
  })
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
  const editor = screen.getByRole('region', { name: 'Wording & evidence' })
  expect(preview.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  click('2. Workbook evidence')
  const evidence = screen.getByRole('button', { name: '2. Workbook evidence' })
  expect(evidence).toHaveAttribute('aria-current', 'step')
  click('Edit wording')
  expect(within(editor).getByRole('heading', { name: 'Wording & evidence' })).toHaveFocus()
  fireEvent.change(within(editor).getByLabelText('Recommendation or next step'), {
    target: { value: 'Agree on the next milestone.' },
  })
  click('Back to slide preview')
  const heading = within(preview).getByRole('heading', { name: 'Your briefing' })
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

it('saves wording explicitly, never captures evidence, default copy or review, and restores only into Plan', async () => {
  const view = start()
  await buildDraft()
  expect(saveLocalDraft).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText(/Opening context/), { target: { value: 'Owner wording' } })
  check('I reviewed this version and its sources')
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Save draft locally' })).toBeEnabled(),
  )
  click('Save draft locally')
  await screen.findByText('Draft saved on this desk. Sources and review were not saved.')
  expect(saveLocalDraft).toHaveBeenCalledWith({
    expectedRevision: null,
    wording: {
      title: 'Decision',
      audience: 'Leadership',
      purpose: 'decision',
      context: 'Owner wording',
    },
  })
  expect(review).not.toHaveBeenCalled()
  expect(exportPdf).not.toHaveBeenCalled()
  view.unmount()
  load.mockClear()

  getSavedDraft.mockResolvedValue({ ok: true, data: wordingDraft })
  render(<AgentsView />)
  click('Open Presentation Builder')
  await screen.findByRole('button', { name: 'Restore saved draft' })
  expect(screen.getByLabelText('Presentation title')).toHaveValue('')
  click('Restore saved draft')
  await screen.findByText(/Draft restored, not reviewed/)
  expect(screen.getByLabelText('Presentation title')).toHaveValue(wordingDraft.wording.title)
  expect(screen.getByLabelText('Purpose')).toHaveValue('status')
  expect(screen.getByText('Owner wording for the review')).toBeVisible()
  expect(screen.getByRole('checkbox', { name: 'Workbook' })).not.toBeChecked()
  expect(screen.getByRole('button', { name: 'Build outline' })).toBeDisabled()
  expect(load).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Save PDF locally' })).not.toBeInTheDocument()

  await buildDraft()
  expect(screen.getByLabelText(/Opening context/)).toHaveValue('Owner wording for the review')
  expect(screen.getByRole('button', { name: 'Save PDF locally' })).toBeDisabled()
})

it('allows a partial save before finding evidence, and discards just the stored copy after confirmation', async () => {
  render(<AgentsView />)
  click('Open Presentation Builder')
  const saveDraft = screen.getByRole('button', { name: 'Save draft locally' })
  expect(saveDraft).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Presentation title'), {
    target: { value: 'A work in progress' },
  })
  await waitFor(() => expect(saveDraft).toBeEnabled())
  click('Save draft locally')
  await screen.findByRole('button', { name: 'Discard saved draft' })
  expect(saveLocalDraft).toHaveBeenCalledWith({
    expectedRevision: null,
    wording: { title: 'A work in progress', audience: '', purpose: 'decision' },
  })
  expect(load).not.toHaveBeenCalled()
  click('Discard saved draft')
  expect(discardLocalDraft).not.toHaveBeenCalled()
  click('Discard saved copy')
  await screen.findByText('Saved draft discarded. Your current wording was not changed.')
  expect(discardLocalDraft).toHaveBeenCalledWith({ expectedRevision: wordingDraft.revision })
  expect(screen.getByLabelText('Presentation title')).toHaveValue('A work in progress')
  expect(screen.queryByRole('button', { name: 'Restore saved draft' })).not.toBeInTheDocument()
})

it('rechecks the saved revision before overwriting working wording during restore', async () => {
  getSavedDraft.mockResolvedValueOnce({ ok: true, data: wordingDraft })
  getSavedDraft.mockResolvedValue({
    ok: true,
    data: {
      ...wordingDraft,
      revision: 'different',
      wording: { ...wordingDraft.wording, title: 'Newer draft' },
    },
  })
  start()
  await screen.findByRole('button', { name: 'Restore saved draft' })
  click('Restore saved draft')
  expect(screen.getByLabelText('Presentation title')).toHaveValue('Decision')
  click('Replace current wording')
  expect(await screen.findByRole('alert')).toHaveAttribute(
    'data-error-code',
    'PRESENTATION_DRAFT_CHANGED',
  )
  expect(screen.getByLabelText('Presentation title')).toHaveValue('Decision')
  expect(screen.getByText('Draft saved on this desk: Newer draft')).toBeVisible()
  expect(saveLocalDraft).not.toHaveBeenCalled()
})

it('blocks overlapping changes and retains the saved copy when its replacement fails', async () => {
  getSavedDraft.mockResolvedValue({ ok: true, data: wordingDraft })
  let complete!: (result: unknown) => void
  saveLocalDraft.mockReturnValueOnce(new Promise((resolve) => (complete = resolve)))
  start()
  await screen.findByRole('button', { name: 'Replace saved draft' })
  click('Replace saved draft')
  for (const name of ['Replace saved draft', 'Restore saved draft', 'Discard saved draft']) {
    expect(screen.getByRole('button', { name })).toBeDisabled()
  }
  await act(async () =>
    complete({
      ok: false,
      error: { code: 'PRESENTATION_DRAFT_UNAVAILABLE', message: 'The saved copy was not changed.' },
    }),
  )
  expect(screen.getByRole('alert')).toHaveTextContent('The saved copy was not changed.')
  expect(screen.getByText('Draft saved on this desk: Saved fictional decision')).toBeVisible()
  expect(screen.getByLabelText('Presentation title')).toHaveValue('Decision')
  expect(saveLocalDraft).toHaveBeenCalledTimes(1)
})

it('uses a bounded slide pager and shows only the selected evidence in the wording panel', async () => {
  start()
  await buildDraft()
  const preview = within(screen.getByRole('region', { name: 'Slide preview' }))
  const nav = within(preview.getByRole('navigation', { name: 'Slide navigation' }))
  const previous = nav.getByRole('button', { name: 'Previous slide' })
  const next = nav.getByRole('button', { name: 'Next slide' })
  expect(previous).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(previous)
  expect(nav.getByText('Slide 1 of 4')).toBeVisible()
  next.focus()
  for (let slide = 2; slide <= 4; slide++) {
    fireEvent.click(next)
    expect(nav.getByText(`Slide ${slide} of 4`)).toBeVisible()
  }
  expect(next).toHaveFocus()
  expect(next).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(next)
  expect(nav.getByText('Slide 4 of 4')).toBeVisible()
  fireEvent.click(previous)
  expect(nav.getByText('Slide 3 of 4')).toBeVisible()
  expect(preview.getByRole('button', { name: '3. Decision to make' })).toHaveAttribute(
    'aria-current',
    'step',
  )

  const editor = within(screen.getByRole('region', { name: 'Wording & evidence' }))
  expect(editor.getByText('1 selected · Workbook')).toBeVisible()
  const summary = editor.getByText('Evidence', { exact: true, selector: 'summary' })
  fireEvent.click(summary)
  expect(editor.getByText('Deal 1', { exact: true })).toBeVisible()
  expect(editor.queryByText('Deal 2', { exact: true })).not.toBeInTheDocument()
  expect(review).not.toHaveBeenCalled()
  expect(exportPdf).not.toHaveBeenCalled()
})

it('places immediate save feedback and a focused error beside the reviewed PDF controls', async () => {
  start()
  await buildDraft()
  const save = screen.getByRole('button', { name: 'Save PDF locally' })
  let finish: (value: unknown) => void = () => {}
  exportPdf.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  check('I reviewed this version and its sources')
  click('Save PDF locally')
  const output = within(screen.getByRole('region', { name: 'Export the reviewed PDF' }))
  expect(output.getByRole('status')).toHaveTextContent('Preparing the reviewed PDF…')
  expect(save).toBeDisabled()
  expect(screen.getByLabelText('Opening slide title')).toBeDisabled()
  await waitFor(() => expect(exportPdf).toHaveBeenCalledOnce())
  await act(async () =>
    finish({
      ok: false,
      error: { code: 'INTERNAL', message: 'The PDF could not be saved. Choose another folder.' },
    }),
  )
  const problem = output.getByRole('alert')
  expect(problem).toHaveTextContent('The PDF could not be saved.')
  expect(problem).toHaveFocus()
  expect(output.queryByRole('status')).not.toBeInTheDocument()
  expect(save).toBeEnabled()
})
