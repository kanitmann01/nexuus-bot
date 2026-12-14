import { type JSX, useCallback, useEffect, useRef, useState } from 'react'
import type { InboxCard, InboxCardActionResult } from '../../shared/inbox-cards'
import { notifyInboxChanged } from './inbox-refresh'
import { useIpcResult } from './use-ipc-result'

const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'
const BUTTON =
  'shrink-0 cursor-pointer whitespace-nowrap rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--text)] transition-opacity motion-reduce:transition-none hover:opacity-80 disabled:cursor-default disabled:opacity-50'
const FIELD =
  'w-full rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-60'

type CardAction = (cardId: string) => Promise<InboxCardActionResult>

const moreInfoText = (card: InboxCard): string | null => {
  const value = card.meta.moreInfoInstruction
  return typeof value === 'string' && value.length > 0 ? value : null
}

/**
 * One suggestion card in the inbox rail. Controls follow what the handler
 * offers: a kind with no primary link shows none, a non-editable kind shows
 * no Edit. Every press goes through the typed bridge and the outcome (a
 * replay refusal or a gone restore) is shown in plain words.
 */
function InboxCardRow({
  card,
  busyId,
  onAction,
}: {
  card: InboxCard
  busyId: string | null
  onAction: (cardId: string, run: CardAction) => void
}): JSX.Element {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(card.draft ?? '')
  const [askingMore, setAskingMore] = useState(false)
  const [instruction, setInstruction] = useState('')
  const busy = busyId === card.id
  const savedInstruction = moreInfoText(card)
  return (
    <article className={`${CARD} flex flex-col gap-1.5`}>
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="m-0 min-w-0 break-words text-base font-semibold">{card.title}</h2>
        {card.isNew ? (
          <span className="shrink-0 rounded-[var(--r-field)] border border-[var(--rule)] px-1.5 py-0.5 text-xs font-medium tracking-wide uppercase">
            New
          </span>
        ) : null}
      </div>
      <p
        className={`m-0 text-sm leading-[1.6] text-[var(--text-2)] ${
          card.kind === 'mail_digest' || card.kind === 'mail_follow_up' ? 'whitespace-pre-line' : ''
        }`}
      >
        {card.body}
      </p>
      {card.draft ? (
        <p className="m-0 text-sm leading-[1.6] text-[var(--text-2)]">Your draft: {card.draft}</p>
      ) : null}
      {savedInstruction ? (
        <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
          More info you asked for: {savedInstruction}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
        <span>
          {card.origin} · {card.kind}
        </span>
        {card.origin === 'sample' ? (
          <span className="rounded-[var(--r-field)] border border-[var(--rule)] px-1.5 py-0.5 font-medium tracking-wide uppercase">
            Sample
          </span>
        ) : null}
        {card.primaryHref ? (
          <a href={card.primaryHref} className="underline">
            Open
          </a>
        ) : null}
      </div>
      <div className="mt-1 flex flex-wrap gap-2">
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() => onAction(card.id, (id) => window.desk.acceptInboxCard({ id }))}
        >
          {card.actionLabel}
        </button>
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() => onAction(card.id, (id) => window.desk.dismissInboxCard({ id }))}
        >
          Dismiss
        </button>
        {card.editable ? (
          <button
            type="button"
            className={BUTTON}
            disabled={busy}
            onClick={() => {
              setDraft(card.draft ?? '')
              setEditing((value) => !value)
            }}
          >
            Edit
          </button>
        ) : null}
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() =>
            onAction(card.id, (id) => window.desk.snoozeInboxCard({ id, until: 'hour' }))
          }
        >
          Snooze 1 hour
        </button>
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() =>
            onAction(card.id, (id) => window.desk.snoozeInboxCard({ id, until: 'morning' }))
          }
        >
          Tomorrow 08:00
        </button>
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() => setAskingMore((value) => !value)}
        >
          More info
        </button>
      </div>
      {editing && card.editable ? (
        <div className="mt-2 flex flex-col gap-2">
          <label htmlFor={`draft-${card.id}`} className="text-xs text-[var(--muted)]">
            Your draft (saved on this suggestion, still waiting)
          </label>
          <textarea
            id={`draft-${card.id}`}
            className={FIELD}
            rows={3}
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div>
            <button
              type="button"
              className={BUTTON}
              disabled={busy}
              onClick={() => onAction(card.id, (id) => window.desk.editInboxCard({ id, draft }))}
            >
              Save draft
            </button>
          </div>
        </div>
      ) : null}
      {askingMore ? (
        <div className="mt-2 flex flex-col gap-2">
          <label htmlFor={`more-${card.id}`} className="text-xs text-[var(--muted)]">
            What more do you want to know? (saved on this suggestion)
          </label>
          <textarea
            id={`more-${card.id}`}
            className={FIELD}
            rows={2}
            value={instruction}
            disabled={busy}
            onChange={(event) => setInstruction(event.target.value)}
          />
          <div>
            <button
              type="button"
              className={BUTTON}
              disabled={busy || instruction.trim().length === 0}
              onClick={() =>
                onAction(card.id, (id) =>
                  window.desk.moreInfoInboxCard({ id, instruction: instruction.trim() }),
                )
              }
            >
              Save note
            </button>
          </div>
        </div>
      ) : null}
    </article>
  )
}

/**
 * The suggestion cards above the mail rows, plus the dismissed shelf. Reads
 * `inbox:cards` (which returns due snoozes on read) and re-reads whenever the
 * inbox revision changes. A bridge without the card methods (older test
 * doubles) renders nothing rather than breaking the mail list.
 */
export function InboxCardsSection({ revision }: { revision: number }): JSX.Element | null {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const load = useCallback(() => {
    void revision
    return window.desk.listInboxCards()
  }, [revision])
  const cards = useIpcResult(load)
  const hasBridge = typeof window.desk.listInboxCards === 'function'
  // The new-since watermark advances only once a count has actually been
  // displayed, through the dedicated seen acknowledgement. The read itself
  // never consumes it, so a discarded first read (StrictMode double effect
  // in development) cannot hide the count from the read that survives.
  const ackedFor = useRef<string | null>(null)
  useEffect(() => {
    if (cards.status !== 'success' || cards.data.newSinceLooked <= 0) return
    if (typeof window.desk.markInboxCardsSeen !== 'function') return
    const key = `${revision}:${cards.data.waiting.map((card) => card.id).join(',')}`
    if (ackedFor.current === key) return
    ackedFor.current = key
    void window.desk.markInboxCardsSeen().catch(() => {
      // The count simply shows again next time; never break the rail for it.
    })
  }, [cards, revision])
  if (!hasBridge) return null

  const runAction = (cardId: string, run: CardAction): void => {
    setBusyId(cardId)
    void run(cardId)
      .then((result) => {
        if (!result.ok) {
          setMessage(result.error.message)
          return
        }
        setMessage(result.data.reason)
        notifyInboxChanged()
      })
      .catch(() => setMessage('The main process did not respond.'))
      .finally(() => setBusyId(null))
  }

  if (cards.status === 'loading') return null
  if (cards.status === 'error') {
    return (
      <p
        role="alert"
        data-error-code={cards.error.code}
        className="m-0 mb-3 text-sm text-[var(--bad)]"
      >
        {cards.error.message}
      </p>
    )
  }
  if (cards.data.waiting.length === 0 && cards.data.dismissed.length === 0) return null

  return (
    <section aria-label="Suggestions" className="mb-3 flex max-w-[620px] flex-col gap-3">
      {cards.data.newSinceLooked > 0 ? (
        <p role="status" className="m-0 text-sm text-[var(--muted)]">
          {`${cards.data.newSinceLooked} new since you last looked.`}
        </p>
      ) : null}
      {message ? (
        <p role="status" className="m-0 text-sm text-[var(--text-2)]">
          {message}
        </p>
      ) : null}
      <ul aria-label="Suggestion cards" className="m-0 flex list-none flex-col gap-3 p-0">
        {cards.data.waiting.map((card) => (
          <li key={card.id}>
            <InboxCardRow card={card} busyId={busyId} onAction={runAction} />
          </li>
        ))}
      </ul>
      {cards.data.dismissed.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h3 className="m-0 text-sm font-semibold">Dismissed</h3>
          <ul aria-label="Dismissed suggestions" className="m-0 flex list-none flex-col gap-2 p-0">
            {cards.data.dismissed.map((card) => (
              <li
                key={card.id}
                className="flex items-center justify-between gap-3 rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface-2)] px-3 py-2"
              >
                <span className="min-w-0 break-words text-sm">{card.title}</span>
                <button
                  type="button"
                  className={BUTTON}
                  disabled={busyId === card.id}
                  onClick={() => runAction(card.id, (id) => window.desk.restoreInboxCard({ id }))}
                >
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}
