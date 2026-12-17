import { type JSX, useState } from 'react'
import type { FollowThroughView } from '../../../shared/follow-through'
import { BUTTON } from '../control-styles'
import {
  CAPTION,
  evidenceSummary,
  FIELD,
  fictionalReviewsEnded,
  instant,
  PANEL,
  PRIMARY,
  parseOwnerDue,
  REVIEW_HEADING_ID,
} from './follow-through-ui'

export function ProjectForm({
  busy,
  add,
}: {
  busy: boolean
  add: (name: string) => Promise<boolean>
}): JSX.Element {
  const [name, setName] = useState('')
  return (
    <form
      className="grid min-w-0 gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (name.trim())
          void add(name.trim()).then((ok) => {
            if (ok) setName('')
          })
      }}
    >
      <label className="grid gap-1 text-sm">
        Project name
        <input
          className={FIELD}
          required
          maxLength={64}
          disabled={busy}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <button type="submit" className={BUTTON} disabled={busy || !name.trim()}>
        Add project
      </button>
    </form>
  )
}

export function ConfirmationForm({
  busy,
  add,
}: {
  busy: boolean
  add: (confirmation: string, dueAt: number) => Promise<boolean>
}): JSX.Element {
  const [text, setText] = useState('')
  const [due, setDue] = useState('')
  const [invalid, setInvalid] = useState(false)
  return (
    <form
      className={PANEL}
      onSubmit={(event) => {
        event.preventDefault()
        const at = parseOwnerDue(due)
        setInvalid(at === null)
        if (at !== null && text.trim())
          void add(text.trim(), at).then((ok) => {
            if (ok) {
              setText('')
              setDue('')
            }
          })
      }}
    >
      <h3 className="m-0 text-base font-semibold">Track a confirmation</h3>
      <label className="grid gap-1 text-sm">
        What are you waiting to have confirmed?
        <input
          className={FIELD}
          required
          value={text}
          maxLength={160}
          disabled={busy}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <label className="grid gap-1 text-sm">
        Due date and time (local)
        <input
          className={FIELD}
          required
          type="datetime-local"
          value={due}
          disabled={busy}
          onChange={(event) => {
            setDue(event.target.value)
            setInvalid(false)
          }}
        />
      </label>
      {invalid ? (
        <p role="alert" className="m-0 text-sm text-[var(--bad)]">
          Choose an unambiguous local date and time.
        </p>
      ) : null}
      <button type="submit" className={PRIMARY} disabled={busy || !text.trim() || !due}>
        Add confirmation
      </button>
    </form>
  )
}

export function ReviewPicker({
  view,
  project,
  busy,
  link,
  openCalendar,
}: {
  view: FollowThroughView
  project: FollowThroughView['projects'][number]
  busy: boolean
  link: (choice: string) => Promise<boolean>
  openCalendar?: (() => void) | undefined
}): JSX.Element {
  const [choice, setChoice] = useState('')
  const fictionalReviewWindowEnded = fictionalReviewsEnded(view)
  const emptyReviewMessage =
    view.mode === 'personal'
      ? 'No eligible future timed occurrence is available. Use a fresh calendar export with a time zone and explicit event identifiers.'
      : fictionalReviewWindowEnded
        ? 'The fictional reviews have passed. Your sample work is still saved. You can review it here or go back to personal projects.'
        : 'No fictional review is available right now.'
  return (
    <section className={PANEL} aria-label="Project review">
      <h3 id={REVIEW_HEADING_ID} tabIndex={-1} className="m-0 scroll-mt-4 text-base font-semibold">
        Link this project’s review
      </h3>
      <p className={`${CAPTION} [overflow-wrap:anywhere]`} dir="auto">
        {evidenceSummary(project.review, fictionalReviewWindowEnded)}
      </p>
      {view.mode === 'sample' && view.choices.length > 0 ? (
        <p className={CAPTION}>
          You can link any future fictional review now. Confirmations you’ve already chosen to wait
          on keep their original review.
        </p>
      ) : null}
      {view.choices.length ? (
        <form
          className="grid min-w-0 gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (choice)
              void link(choice).then((ok) => {
                if (ok) setChoice('')
              })
          }}
        >
          <label className="grid min-w-0 gap-1 text-sm">
            Upcoming review occurrence
            <select
              className={FIELD}
              disabled={busy}
              value={choice}
              required
              onChange={(event) => setChoice(event.target.value)}
            >
              <option value="">Choose an exact calendar occurrence</option>
              {view.choices.map((event) => (
                <option key={event.id} value={event.id}>
                  {event.title} · {instant(event.startsAt)} · {event.sourceLabel}
                </option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            className={BUTTON}
            disabled={busy || !view.choices.some(({ id }) => id === choice)}
          >
            Link selected review
          </button>
        </form>
      ) : (
        <p className={CAPTION}>{emptyReviewMessage}</p>
      )}
      {view.mode === 'personal' && openCalendar ? (
        <button
          className={`${BUTTON} justify-self-start`}
          type="button"
          disabled={busy}
          onClick={openCalendar}
        >
          Open Calendar
        </button>
      ) : null}
    </section>
  )
}
