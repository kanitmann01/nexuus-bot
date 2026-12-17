import { type JSX, useCallback, useEffect, useRef, useState } from 'react'
import type { IpcError } from '../../shared/ipc-contract'
import {
  PRESENTATION_EVIDENCE_LIMIT,
  PRESENTATION_KIND_LABELS,
  PRESENTATION_KINDS,
  PRESENTATION_PURPOSE_LABELS,
  PRESENTATION_PURPOSES,
  PRESENTATION_TEXT_CAP,
  type PresentationBrief,
  type PresentationDraft,
  type PresentationEdits,
  type PresentationEvidence,
  type PresentationEvidenceGroup,
  type PresentationKind,
  type PresentationPurpose,
  type PresentationSelection,
  type PresentationWording,
  presentationBriefSchema,
  presentationEditsSchema,
  type SavedPresentationDraft,
} from '../../shared/presentation'
import { composePresentationDeck, type PresentationDeck } from '../../shared/presentation-deck'
import { presentationDocument } from '../../shared/presentation-document'
import { BUTTON, BUTTON_SMALL } from './control-styles'
import {
  DraftStoreStatus,
  SavedBriefingShelf,
  SavedWordingPreview,
  useSavedBriefing,
} from './presentation-saved-briefing'

const PANEL =
  'min-w-0 rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface)] p-5 sm:p-6'
const REVIEW_PANEL =
  'grid min-w-0 content-start gap-3 rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] p-4'
const REVIEW_EYEBROW = 'm-0 text-xs font-semibold uppercase tracking-wide text-[var(--muted)]'
const PAGER_BUTTON =
  'grid size-8 cursor-pointer place-items-center rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] text-lg leading-none hover:bg-[var(--accent-tint)] aria-disabled:cursor-not-allowed aria-disabled:opacity-45'
const QUIET_BUTTON =
  'cursor-pointer rounded-[var(--r-field)] px-1 py-1 text-left text-sm font-medium text-[var(--muted)] hover:text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-50'
const FIELD =
  'w-full min-w-0 rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)]'
const CAPTION = 'text-sm leading-relaxed text-[var(--muted)]'
const PRIMARY =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--accent)] bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50'
const PREVIEW_HEADING = 'presentation-preview-heading'
const EDIT_HEADING = 'presentation-edit-heading'

/** A shortcut moves both the visible scroll position and the keyboard reader. */
const focusReviewPanel = (id: string): void => {
  const heading = document.getElementById(id)
  heading?.focus({ preventScroll: true })
  heading?.scrollIntoView?.({ block: 'start' })
}

const noEvidence: Record<Exclude<PresentationEvidenceGroup['state'], 'ready'>, string> = {
  missing: 'No source file is connected. Check the source in Settings.',
  unavailable: 'Could not read the current source. Check or reconnect it in Settings.',
  empty: 'There are no records to add from this source.',
  paused: 'Workbook reading is paused. Resume it in Settings before adding records.',
}

const evidenceDescription = (item: PresentationEvidence): string => {
  const values =
    item.details.type === 'workbook'
      ? [
          item.details.amount && `Amount: ${item.details.amount}`,
          item.details.stage && `Stage: ${item.details.stage}`,
          item.details.region && `Region: ${item.details.region}`,
          item.details.close && `Close: ${item.details.close}`,
        ]
      : []
  return [
    item.fileName,
    item.locator,
    ...values,
    item.sample && 'Sample data',
    item.excerpt && 'Excerpt',
  ]
    .filter(Boolean)
    .join(' · ')
}

function EvidenceChoices({
  group,
  chosen,
  toggle,
}: {
  group: PresentationEvidenceGroup
  chosen: readonly string[]
  toggle: (id: string) => void
}): JSX.Element {
  const name = PRESENTATION_KIND_LABELS[group.kind]
  return (
    <section aria-label={`${name} evidence`} className="grid min-w-0 gap-2">
      <h3 className="m-0 font-semibold">{name}</h3>
      {group.state !== 'ready' ? (
        <p className="m-0 text-sm text-[var(--muted)]">{noEvidence[group.state]}</p>
      ) : (
        <>
          {group.available > group.items.length ? (
            <p className="m-0 text-sm text-[var(--muted)]">
              Showing the first {group.items.length} of {group.available} records.
            </p>
          ) : null}
          {group.items.map((item) => (
            <label
              key={item.id}
              className="flex min-w-0 cursor-pointer items-start gap-3 rounded-[var(--r-card)] border border-[var(--rule)] p-3 hover:bg-[var(--surface-2)]"
            >
              <input
                type="checkbox"
                className="mt-1 shrink-0 accent-[var(--accent)]"
                aria-label={item.title}
                aria-describedby={`detail-${item.id}`}
                checked={chosen.includes(item.id)}
                disabled={!chosen.includes(item.id) && chosen.length >= PRESENTATION_EVIDENCE_LIMIT}
                onChange={() => toggle(item.id)}
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span dir="auto" className="block text-sm font-semibold">
                  {item.title}
                </span>
                <span id={`detail-${item.id}`} dir="auto" className={CAPTION}>
                  {evidenceDescription(item)}
                </span>
              </span>
            </label>
          ))}
        </>
      )}
    </section>
  )
}

function ReviewSlides({
  deck,
  index,
  select,
}: {
  deck: PresentationDeck
  index: number
  select: (index: number) => void
}): JSX.Element {
  const slide = deck.slides[index]
  const sourcesTabs = useRef(new Map<number, HTMLButtonElement>())
  const last = deck.slides.length - 1
  return (
    <>
      <iframe
        title={`Slide ${index + 1} preview: ${slide?.title ?? 'Presentation'}`}
        sandbox=""
        referrerPolicy="no-referrer"
        className="block aspect-video w-full min-w-0 rounded-[var(--r-card)] border border-[var(--rule-strong)] bg-[var(--canvas)]"
        srcDoc={presentationDocument(deck, index)}
      />
      <nav aria-label="Slide navigation" className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={PAGER_BUTTON}
          aria-label="Previous slide"
          aria-disabled={index === 0}
          onClick={() => {
            if (index > 0) select(index - 1)
          }}
        >
          <span aria-hidden="true">‹</span>
        </button>
        <p aria-live="polite" className="m-0 px-1 text-sm font-medium tabular-nums">
          Slide {index + 1} of {deck.slides.length}
        </p>
        <button
          type="button"
          className={PAGER_BUTTON}
          aria-label="Next slide"
          aria-disabled={index === last}
          onClick={() => {
            if (index < last) select(index + 1)
          }}
        >
          <span aria-hidden="true">›</span>
        </button>
      </nav>
      <ol
        className="m-0 flex min-w-0 list-none flex-wrap gap-1.5 border-t border-[var(--rule)] p-0 pt-3"
        aria-label="Presentation outline"
      >
        {deck.slides.map((page, pageIndex) => (
          <li key={page.role === 'opening' ? 'opening' : page.title} className="min-w-0">
            <button
              type="button"
              ref={(node) => {
                if (page.role !== 'sources') return
                if (node) sourcesTabs.current.set(pageIndex, node)
                else sourcesTabs.current.delete(pageIndex)
              }}
              className={`${BUTTON_SMALL} max-w-full border-[var(--rule-strong)] [overflow-wrap:anywhere] aria-[current=step]:border-[var(--accent)] aria-[current=step]:bg-[var(--accent-tint)] aria-[current=step]:font-semibold`}
              aria-current={index === pageIndex ? 'step' : undefined}
              onClick={() => select(pageIndex)}
            >
              {pageIndex + 1}. {page.role === 'opening' ? 'Opening' : page.title}
            </button>
          </li>
        ))}
      </ol>
      {slide && (slide.role === 'workbook' || slide.role === 'calendar') ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className={CAPTION}>Trace the evidence:</span>
          {slide.items.map((item) => (
            <button
              type="button"
              key={item.id}
              aria-label={`Source S${item.citation}: ${item.title}`}
              className={BUTTON_SMALL}
              onClick={() => {
                const sourceIndex = deck.slides.findIndex(
                  (page) =>
                    page.role === 'sources' && page.items.some((source) => source.id === item.id),
                )
                if (sourceIndex === -1) return
                select(sourceIndex)
                sourcesTabs.current.get(sourceIndex)?.focus()
              }}
            >
              S{item.citation}
            </button>
          ))}
        </div>
      ) : null}
      {slide?.role === 'sources' ? (
        <ol aria-label="Sources" className="m-0 grid list-none gap-2 p-0">
          {slide.items.map((item) => (
            <li key={item.id} className="min-w-0 [overflow-wrap:anywhere]">
              <strong className="text-sm">
                S{item.citation} · {item.title}
              </strong>
              <p dir="auto" className={`m-0 ${CAPTION}`}>
                {evidenceDescription(item)}
              </p>
            </li>
          ))}
        </ol>
      ) : null}
    </>
  )
}

function ReviewEvidenceSummary({
  evidence,
}: {
  evidence: readonly PresentationEvidence[]
}): JSX.Element {
  const kinds = PRESENTATION_KINDS.filter((kind) =>
    evidence.some(({ details }) => details.type === kind),
  )
  return (
    <details className="min-w-0 rounded-[var(--r-card)] border border-[var(--rule)] px-3 py-2">
      <summary className="cursor-pointer text-sm font-semibold">
        Evidence
        <span className="ml-2 text-xs font-normal text-[var(--muted)]">
          {evidence.length} selected ·{' '}
          {kinds.map((kind) => PRESENTATION_KIND_LABELS[kind]).join(' + ')}
        </span>
      </summary>
      <p className="mt-2 mb-0 text-xs text-[var(--muted)]">
        Selected source facts stay as captured.
      </p>
      <ul className="mt-2 mb-0 grid min-w-0 list-none gap-2 p-0">
        {evidence.map((item) => (
          <li key={item.id} className="min-w-0 text-sm [overflow-wrap:anywhere]" dir="auto">
            <strong>{item.title}</strong>
            <span className="block text-xs text-[var(--muted)]">{evidenceDescription(item)}</span>
          </li>
        ))}
      </ul>
    </details>
  )
}

export function PresentationBuilder({ onBack }: { onBack: () => void }): JSX.Element {
  const [wording, setWording] = useState<PresentationWording>({
    title: '',
    audience: '',
    purpose: 'decision',
  })
  const brief: PresentationBrief = {
    title: wording.title,
    audience: wording.audience,
    purpose: wording.purpose,
  }
  const [kinds, setKinds] = useState<PresentationKind[]>([])
  const [selection, setSelection] = useState<PresentationSelection>()
  const [chosen, setChosen] = useState<string[]>([])
  const [draft, setDraft] = useState<PresentationDraft>()
  const edits: PresentationEdits | undefined = draft
    ? {
        title: wording.title,
        context: wording.context ?? draft.edits.context,
        nextStep: wording.nextStep ?? draft.edits.nextStep,
      }
    : undefined
  const [index, setIndex] = useState(0)
  const [reviewed, setReviewed] = useState(false)
  const [pending, setPending] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState<IpcError>()
  const run = useRef<{ active: boolean; running: boolean; selectionId?: string }>({
    active: true,
    running: false,
  })
  const headingId = draft ? 'presentation-review-title' : 'presentation-plan-title'
  const focusOutcome = useCallback((node: HTMLParagraphElement | null) => {
    node?.focus()
  }, [])

  useEffect(() => {
    const session = run.current
    session.active = true
    return () => {
      session.active = false
      if (session.selectionId)
        void window.desk.discardPresentation({ selectionId: session.selectionId }).catch(() => {})
    }
  }, [])

  useEffect(() => {
    document.getElementById(headingId)?.focus()
  }, [headingId])

  const perform = async (label: string, action: () => Promise<void>): Promise<void> => {
    if (run.current.running) return
    run.current.running = true
    setPending(label)
    setError(undefined)
    setNotice('')
    try {
      await action()
    } catch {
      if (run.current.active)
        setError({ code: 'INTERNAL', message: 'The presentation tool is unavailable. Try again.' })
    } finally {
      run.current.running = false
      if (run.current.active) setPending('')
    }
  }

  const forgetSelection = (): void => {
    const { selectionId } = run.current
    delete run.current.selectionId
    if (selectionId) void window.desk.discardPresentation({ selectionId }).catch(() => {})
    setSelection(undefined)
    setChosen([])
    setReviewed(false)
    setError(undefined)
    setNotice('')
  }

  const findEvidence = (): void => {
    void perform('Finding local evidence…', async () => {
      const result = await window.desk.loadPresentationEvidence({ kinds })
      if (!run.current.active) {
        if (result.ok) await window.desk.discardPresentation({ selectionId: result.data.id })
        return
      }
      if (!result.ok) {
        setError(result.error)
        return
      }
      run.current.selectionId = result.data.id
      setSelection(result.data)
      setChosen([])
    })
  }

  const build = (): void => {
    const validated = presentationBriefSchema.safeParse(brief)
    if (!selection || chosen.length === 0 || !validated.success) return
    void perform('Building the outline…', async () => {
      const result = await window.desk.buildPresentationOutline({
        ...validated.data,
        selectionId: selection.id,
        evidenceIds: chosen,
      })
      if (!run.current.active) return
      if (!result.ok) {
        setError(result.error)
        return
      }
      setDraft(result.data)
      setIndex(0)
      setReviewed(false)
    })
  }

  const edit = (patch: Partial<PresentationWording>): void => {
    setWording((before) => ({ ...before, ...patch }))
    setReviewed(false)
    setNotice('')
    setError(undefined)
  }

  const restoreDraft = (record: SavedPresentationDraft): void => {
    forgetSelection()
    setWording(record.wording)
    setKinds([])
    setDraft(undefined)
    setIndex(0)
    setNotice('Draft restored, not reviewed. Find and choose sources again before building.')
  }

  const save = (): void => {
    const validated = presentationEditsSchema.safeParse(edits)
    if (!draft || !validated.success || !reviewed) return
    void perform('Preparing the reviewed PDF…', async () => {
      const approved = await window.desk.reviewPresentation({
        draftId: draft.id,
        edits: validated.data,
        reviewed: true,
      })
      if (!run.current.active) return
      if (!approved.ok) {
        setError(approved.error)
        return
      }
      const result = await window.desk.exportPresentation(approved.data)
      if (!run.current.active) return
      if (!result.ok) {
        setError(result.error)
        return
      }
      if (result.data.saved) {
        setNotice(`Saved ${result.data.fileName} to the folder you chose.`)
        setReviewed(false)
      } else {
        setNotice('Save cancelled. No file was written.')
      }
    })
  }

  const saved = useSavedBriefing({
    wording,
    perform,
    onNotice: setNotice,
    onError: setError,
    onRestore: restoreDraft,
  })
  const busy = pending !== ''
  const preview = edits ? presentationEditsSchema.safeParse(edits) : undefined
  const deck = draft && preview?.success ? composePresentationDeck(draft, preview.data) : undefined
  const validBrief = presentationBriefSchema.safeParse(brief).success
  const savedRecord = saved.draft
  const draftSave = (
    <button type="button" className={BUTTON} disabled={busy || !saved.canSave} onClick={saved.save}>
      {savedRecord ? 'Replace saved draft' : 'Save draft locally'}
    </button>
  )
  const draftStatus = saved.error ? (
    <DraftStoreStatus message={saved.error} busy={busy} refresh={saved.refresh} />
  ) : null
  const outcome = (
    <>
      {pending || notice ? (
        <p
          ref={notice ? focusOutcome : undefined}
          tabIndex={notice ? -1 : undefined}
          role="status"
          className={`m-0 ${CAPTION} [overflow-wrap:anywhere]`}
        >
          {pending || notice}
        </p>
      ) : null}
      {error ? (
        <p
          ref={focusOutcome}
          tabIndex={-1}
          role="alert"
          data-error-code={error.code}
          className="m-0 text-sm text-[var(--bad)]"
        >
          {error.message}
        </p>
      ) : null}
    </>
  )
  return (
    <section
      aria-labelledby={headingId}
      className={`@container/builder grid w-full min-w-0 gap-4 ${draft ? 'max-w-[76rem]' : 'max-w-5xl'}`}
    >
      <header className="grid min-w-0 gap-2">
        <p className={REVIEW_EYEBROW}>Agents / Presentation Builder</p>
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2
              tabIndex={-1}
              id={headingId}
              className="m-0 text-3xl leading-tight font-semibold tracking-tight"
            >
              {draft ? 'Review the briefing' : 'Plan your briefing'}
            </h2>
            {draft ? (
              <p
                dir="auto"
                className="mt-1 mb-0 text-base text-[var(--text-2)] [overflow-wrap:anywhere]"
              >
                {wording.title.trim() || 'Untitled briefing'}
              </p>
            ) : null}
          </div>
          <button type="button" className={QUIET_BUTTON} onClick={onBack} disabled={busy}>
            Back to agents
          </button>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="rounded-full bg-[var(--accent-tint)] px-2.5 py-1 text-xs font-semibold text-[var(--accent-text)]">
            {draft ? 'Review · 2 of 2' : 'Plan · 1 of 2'}
          </span>
          <span className={CAPTION}>
            {draft ? 'Local output · nothing is sent' : 'Local sources · no AI calls or uploads'}
          </span>
        </div>
        {draft ? (
          <nav
            aria-label="Presentation review shortcuts"
            className="flex flex-wrap gap-2 @min-[46rem]/builder:hidden"
          >
            <button
              type="button"
              className={BUTTON_SMALL}
              onClick={() => focusReviewPanel(PREVIEW_HEADING)}
            >
              Go to slide preview
            </button>
            <button
              type="button"
              className={BUTTON_SMALL}
              onClick={() => focusReviewPanel(EDIT_HEADING)}
            >
              Go to wording and export
            </button>
          </nav>
        ) : (
          <p className={`m-0 ${CAPTION}`}>
            Choose an audience, a purpose and the local evidence that belongs in the deck.
          </p>
        )}
      </header>

      {!draft ? outcome : null}
      {!draft && savedRecord ? (
        <SavedBriefingShelf
          key={savedRecord.revision}
          record={savedRecord}
          busy={busy}
          working={saved.hasWorkingWording || selection !== undefined}
          restore={saved.restore}
          discard={saved.discard}
        />
      ) : null}

      {draft && edits ? (
        <div className="grid min-w-0 gap-4 @min-[46rem]/builder:grid-cols-[minmax(0,1.6fr)_minmax(17.5rem,1fr)]">
          <section aria-label="Slide preview" className={REVIEW_PANEL}>
            <div className="flex min-w-0 flex-wrap items-end justify-between gap-2">
              <div className="grid gap-1">
                <p className={REVIEW_EYEBROW}>Slide preview</p>
                <h3
                  tabIndex={-1}
                  id={PREVIEW_HEADING}
                  className="m-0 scroll-mt-4 text-lg font-semibold"
                >
                  Your briefing
                </h3>
              </div>
              <button
                type="button"
                className={`${BUTTON_SMALL} @min-[46rem]/builder:hidden`}
                onClick={() => focusReviewPanel(EDIT_HEADING)}
              >
                Edit wording
              </button>
            </div>
            {deck ? (
              <ReviewSlides deck={deck} index={index} select={setIndex} />
            ) : (
              <div className="grid aspect-video place-items-center rounded-[var(--r-card)] border border-dashed border-[var(--rule-strong)] bg-[var(--surface)] p-4 text-center">
                <p role="status" className={`m-0 ${CAPTION}`}>
                  Add a slide title and a next step to preview this revision.
                </p>
              </div>
            )}
          </section>
          <section aria-labelledby={EDIT_HEADING} className={REVIEW_PANEL}>
            <div className="grid gap-1">
              <p className={REVIEW_EYEBROW}>Edit before exporting</p>
              <h3 tabIndex={-1} id={EDIT_HEADING} className="m-0 scroll-mt-4 text-lg font-semibold">
                Wording &amp; evidence
              </h3>
            </div>
            <fieldset
              aria-labelledby={EDIT_HEADING}
              disabled={busy}
              className="m-0 grid min-w-0 gap-2.5 border-0 p-0"
            >
              <label className="grid gap-1 text-sm">
                Opening slide title
                <textarea
                  className={`${FIELD} resize-y`}
                  value={edits.title}
                  rows={1}
                  maxLength={PRESENTATION_TEXT_CAP.title}
                  onChange={(event) => edit({ title: event.target.value })}
                />
              </label>
              <label className="grid gap-1 text-sm">
                <span>
                  Opening context <span className="text-[var(--muted)]">(optional)</span>
                </span>
                <textarea
                  className={`${FIELD} resize-y`}
                  value={edits.context}
                  rows={2}
                  maxLength={PRESENTATION_TEXT_CAP.context}
                  onChange={(event) => edit({ context: event.target.value })}
                />
              </label>
              <label className="grid gap-1 text-sm">
                Recommendation or next step
                <textarea
                  className={`${FIELD} resize-y`}
                  value={edits.nextStep}
                  rows={2}
                  maxLength={PRESENTATION_TEXT_CAP.nextStep}
                  onChange={(event) => edit({ nextStep: event.target.value })}
                />
              </label>
            </fieldset>
            <ReviewEvidenceSummary evidence={draft.evidence} />
            <section
              aria-label="Export the reviewed PDF"
              className="grid min-w-0 gap-2.5 border-t border-[var(--rule)] pt-3"
            >
              <label className="flex cursor-pointer items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5 shrink-0 accent-[var(--accent)]"
                  checked={reviewed}
                  disabled={busy || !preview?.success}
                  onChange={(event) => setReviewed(event.target.checked)}
                />
                I reviewed this version and its sources
              </label>
              <div className="flex min-w-0 flex-wrap gap-2 @min-[46rem]/builder:flex-col @min-[46rem]/builder:items-start">
                <button
                  type="button"
                  className={PRIMARY}
                  disabled={!reviewed || busy || !preview?.success}
                  onClick={save}
                >
                  Save PDF locally
                </button>
                {draftSave}
              </div>
              {outcome}
              {draftStatus}
              <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
                Fixed PDF, not PowerPoint. A saved draft keeps only your wording. Leaving discards
                unsaved edits.
              </p>
              <button
                type="button"
                className={`${QUIET_BUTTON} justify-self-start`}
                disabled={busy}
                onClick={() => {
                  setDraft(undefined)
                  setReviewed(false)
                  setError(undefined)
                  setNotice('')
                }}
              >
                Change audience or sources
              </button>
            </section>
            <button
              type="button"
              className={`${BUTTON_SMALL} justify-self-start @min-[46rem]/builder:hidden`}
              onClick={() => focusReviewPanel(PREVIEW_HEADING)}
            >
              Back to slide preview
            </button>
          </section>
        </div>
      ) : (
        <form
          className={PANEL}
          onSubmit={(event) => {
            event.preventDefault()
            build()
          }}
        >
          <fieldset disabled={busy} className="m-0 grid min-w-0 gap-4 border-0 p-0">
            <legend className="mb-3 font-semibold">Brief and source choices</legend>
            <label className="grid gap-1 text-sm">
              Presentation title
              <input
                required
                className={FIELD}
                maxLength={PRESENTATION_TEXT_CAP.title}
                value={brief.title}
                placeholder="Quarterly rollout review"
                onChange={(event) => edit({ title: event.target.value })}
              />
            </label>
            <div className="grid min-w-0 gap-3 min-[1130px]:grid-cols-2">
              <label className="grid gap-1 text-sm">
                Audience
                <input
                  required
                  className={FIELD}
                  maxLength={PRESENTATION_TEXT_CAP.audience}
                  value={brief.audience}
                  placeholder="Leadership team"
                  onChange={(event) => edit({ audience: event.target.value })}
                />
              </label>
              <label className="grid gap-1 text-sm">
                Purpose
                <select
                  className={FIELD}
                  value={brief.purpose}
                  onChange={(event) => edit({ purpose: event.target.value as PresentationPurpose })}
                >
                  {PRESENTATION_PURPOSES.map((purpose) => (
                    <option key={purpose} value={purpose}>
                      {PRESENTATION_PURPOSE_LABELS[purpose]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <SavedWordingPreview wording={wording} />
            <fieldset className="m-0 grid min-w-0 gap-3 border-0 p-0">
              <legend className="mb-2 font-semibold">Read from</legend>
              <div className="flex flex-wrap gap-4">
                {PRESENTATION_KINDS.map((kind) => (
                  <label key={kind} className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="accent-[var(--accent)]"
                      checked={kinds.includes(kind)}
                      onChange={() => {
                        forgetSelection()
                        setKinds(
                          kinds.includes(kind)
                            ? kinds.filter((value) => value !== kind)
                            : [...kinds, kind],
                        )
                      }}
                    />
                    {PRESENTATION_KIND_LABELS[kind]}
                  </label>
                ))}
              </div>
              <button
                type="button"
                className={`${BUTTON} justify-self-start`}
                disabled={kinds.length === 0}
                onClick={findEvidence}
              >
                Find local evidence
              </button>
            </fieldset>
            {selection ? (
              <div className="grid min-w-0 gap-4 border-t border-[var(--rule)] pt-4">
                <p className={`m-0 ${CAPTION}`}>
                  Pick up to {PRESENTATION_EVIDENCE_LIMIT} records. Only what you select goes in the
                  slides. {chosen.length} selected.
                </p>
                {selection.groups.map((group) => (
                  <EvidenceChoices
                    key={group.kind}
                    group={group}
                    chosen={chosen}
                    toggle={(id) =>
                      setChosen((before) =>
                        before.includes(id)
                          ? before.filter((value) => value !== id)
                          : [...before, id],
                      )
                    }
                  />
                ))}
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                className={PRIMARY}
                disabled={chosen.length === 0 || !validBrief}
              >
                Build outline
              </button>
              {draftSave}
            </div>
            <p className={`m-0 ${CAPTION}`}>
              Save one draft on this desk. Only the wording you enter is kept.
            </p>
            {draftStatus}
          </fieldset>
        </form>
      )}
    </section>
  )
}
