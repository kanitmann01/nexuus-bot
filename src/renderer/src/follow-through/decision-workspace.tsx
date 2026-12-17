import { type JSX, type Ref, useEffect, useId, useRef, useState } from 'react'
import type { ReviewEvidence } from '../../../shared/follow-through'
import { BUTTON } from '../control-styles'
import { CAPTION, evidenceSummary, FIELD, instant, PANEL } from './follow-through-ui'

type Decision =
  | { state: 'act'; reason: 'no-rule' | 'due-first' | 'due-now' | 'owner-draft' }
  | { state: 'wait'; basis: 'owner' | 'learned'; until: number }
  | { state: 'review'; reason: Exclude<ReviewEvidence['status'], 'current'> }
  | { state: 'closed' }

export interface DecisionItem {
  id: string
  confirmation: string
  dueAt: number
  handling: 'open' | 'deferred' | 'drafted' | 'closed'
  canWait: boolean
  decision: Decision
}

export interface ProjectLearning {
  status: 'off' | 'observing' | 'learned' | 'mixed'
  items: number
  reviews: number
}

const plan = (item: DecisionItem, reviewSummary: string, uncertain: boolean) => {
  if (item.decision.state === 'closed')
    return { title: 'Confirmation received', why: 'You marked this item received.' }
  if (item.decision.state === 'wait') {
    if (uncertain) {
      return {
        title: 'Check the review again',
        why: 'The previous Wait result is no longer current. Check the calendar before relying on it.',
      }
    }
    return {
      title: 'Wait for the linked review',
      why:
        item.decision.basis === 'owner'
          ? 'You chose to wait for this confirmation. The linked review begins before its due time.'
          : 'The linked review begins before the due time. Nexuus learned from your earlier choices for this project.',
    }
  }
  if (item.decision.state === 'review')
    return { title: 'Check the linked evidence', why: reviewSummary }
  switch (item.decision.reason) {
    case 'due-now':
      return {
        title: 'Confirmation is due',
        why: 'The due time has arrived. Don’t wait for the review.',
      }
    case 'due-first':
      return {
        title: 'Draft a nudge first',
        why: 'This confirmation is due at or before the linked review, so the due time comes first.',
      }
    case 'owner-draft':
      return { title: 'Draft ready to edit', why: 'You chose to draft now. Nothing was sent.' }
    default:
      return {
        title: 'Choose the next step',
        why: 'There is no learned preference to wait for this confirmation.',
      }
  }
}

function NudgeDraft({
  item,
  focusDraft,
}: {
  item: DecisionItem
  focusDraft: boolean
}): JSX.Element {
  const [draft, setDraft] = useState(
    `Hi, could you confirm this by ${instant(item.dueAt)}?\n\n${item.confirmation}\n\nThanks.`,
  )
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (focusDraft) field.current?.focus()
  }, [focusDraft])
  return (
    <label className="grid min-w-0 gap-2 border-t border-[var(--rule)] pt-3 text-sm font-medium">
      Local nudge draft
      <textarea
        ref={field}
        className={`${FIELD} min-h-24 resize-y`}
        rows={3}
        maxLength={1600}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <span className={CAPTION}>Editable here. Nothing is sent or copied automatically.</span>
    </label>
  )
}

/** The decision is visible before any setup or editing forms. */
export function DecisionWorkspace({
  item,
  projectName,
  review,
  learning,
  uncertain,
  busy,
  onWait,
  onDraft,
  focusDraft = false,
  fictionalReviewWindowEnded = false,
  headingRef,
}: {
  item: DecisionItem
  projectName: string
  review: ReviewEvidence
  learning: ProjectLearning
  uncertain: boolean
  busy: boolean
  onWait: () => void
  onDraft: () => void
  focusDraft?: boolean
  fictionalReviewWindowEnded?: boolean
  headingRef?: Ref<HTMLHeadingElement> | undefined
}): JSX.Element {
  const heading = useId()
  const reviewSummary = evidenceSummary(review, fictionalReviewWindowEnded)
  const recommendation = plan(item, reviewSummary, uncertain)
  const waiting = item.decision.state === 'wait' && !uncertain
  const drafted = item.handling === 'drafted'
  const closed = item.handling === 'closed'
  return (
    <section aria-labelledby={heading} className={PANEL}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p className="m-0 text-xs font-semibold text-[var(--accent-text)]" dir="auto">
            {projectName}
          </p>
          <h3
            id={heading}
            ref={headingRef}
            tabIndex={-1}
            className="my-1 text-lg font-semibold"
            dir="auto"
          >
            {item.confirmation}
          </h3>
          <p className="m-0 text-base font-semibold" role="status">
            {recommendation.title}
          </p>
        </div>
      </div>
      <dl className="m-0 grid gap-1 text-sm [overflow-wrap:anywhere]">
        <div>
          <dt className="inline font-semibold">Due: </dt>
          <dd className="inline m-0">{instant(item.dueAt)}</dd>
        </div>
        <div>
          <dt className="inline font-semibold">
            {uncertain ? 'Last checked review: ' : 'Linked review: '}
          </dt>
          <dd className="inline m-0" dir="auto">
            {reviewSummary}
          </dd>
        </div>
      </dl>
      {!closed ? (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={BUTTON}
            disabled={busy || uncertain || !item.canWait || item.handling === 'deferred'}
            onClick={onWait}
          >
            Wait for review
          </button>
          {!drafted ? (
            <button type="button" className={BUTTON} disabled={busy} onClick={onDraft}>
              Draft a nudge
            </button>
          ) : null}
        </div>
      ) : null}
      <details className="text-sm">
        <summary className="cursor-pointer font-medium">Why this recommendation?</summary>
        <p className={`mt-2 ${CAPTION}`}>{recommendation.why}</p>
        {learning.status === 'learned' ? (
          <p className={`mt-1 ${CAPTION}`}>
            Learning is scoped to this project: {learning.items} matching choices across{' '}
            {learning.reviews} linked reviews.
          </p>
        ) : null}
        {waiting && item.decision.state === 'wait' ? (
          <p className={`mt-1 ${CAPTION}`}>
            Wait until {instant(item.decision.until)}. Nothing runs automatically at that time.
          </p>
        ) : null}
      </details>
      {drafted ? <NudgeDraft key={item.id} item={item} focusDraft={focusDraft} /> : null}
    </section>
  )
}

export function LearningControls({
  scope,
  learning,
  enabled,
  busy,
  onUndo,
  onSetting,
  onForget,
}: {
  scope: 'sample' | 'personal'
  learning: ProjectLearning | undefined
  enabled: boolean
  busy: boolean
  onUndo: () => void
  onSetting: (enabled: boolean) => void
  onForget: () => void
}): JSX.Element {
  const [confirmForget, setConfirmForget] = useState(false)
  const projectMessage =
    learning?.status === 'learned'
      ? `Using a preference learned from ${learning.items} matching choices across ${learning.reviews} linked reviews for this project.`
      : learning?.status === 'mixed'
        ? 'Your choices for this project differ, so no preference is applied.'
        : learning?.status === 'observing'
          ? 'No project preference yet. You can keep choosing what to do normally.'
          : 'Learning is off for this project.'
  return (
    <details className={PANEL}>
      <summary className="cursor-pointer font-semibold">Learning and control</summary>
      <div className="mt-3 grid gap-3">
        <p className={CAPTION}>{projectMessage}</p>
        <p className={CAPTION}>
          {scope === 'sample'
            ? 'These settings affect only the fictional sample.'
            : 'Preferences stay on this device and apply only to the project they came from.'}
        </p>
        <div className="flex flex-wrap gap-2">
          {learning?.status === 'learned' ? (
            <button type="button" className={BUTTON} disabled={busy} onClick={onUndo}>
              Undo project learning
            </button>
          ) : null}
          <button
            type="button"
            className={BUTTON}
            disabled={busy}
            onClick={() => onSetting(!enabled)}
          >
            {enabled ? 'Turn learning off' : 'Turn learning on'}
          </button>
          {!confirmForget ? (
            <button
              type="button"
              className={BUTTON}
              disabled={busy}
              onClick={() => setConfirmForget(true)}
            >
              Forget learned preferences
            </button>
          ) : null}
        </div>
        {confirmForget ? (
          <div className="grid gap-2">
            <p role="status" className={CAPTION}>
              Forget the choices used for learning? Your projects and confirmations stay.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={BUTTON}
                disabled={busy}
                onClick={() => {
                  onForget()
                  setConfirmForget(false)
                }}
              >
                Forget learning
              </button>
              <button type="button" className={BUTTON} onClick={() => setConfirmForget(false)}>
                Keep learning history
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </details>
  )
}
