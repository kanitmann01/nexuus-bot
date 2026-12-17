import { type JSX, useCallback, useEffect, useState } from 'react'
import type { Commitment } from '../../shared/commitment'
import {
  KEY_COMMITMENT_FALLBACK_LABEL,
  type KeyCommitment,
  type KeyCommitmentMode,
} from '../../shared/key-commitment'
import { BUTTON } from './control-styles'
import type { MeetingTarget } from './source-target'

type State =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: KeyCommitment }

const formatTime = (epochMs: number): string =>
  new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(epochMs)

const meetingLine = (meeting: NonNullable<KeyCommitment['meeting']>): string =>
  meeting.endsAt === null
    ? formatTime(meeting.startsAt)
    : `${formatTime(meeting.startsAt)} to ${formatTime(meeting.endsAt)}`

const HEADING = 'mb-2 mt-5 text-base font-semibold'
const SMALL_BUTTON = `${BUTTON} px-2 py-1 text-xs`

/**
 * Today's key commitment on the Desk, after the brief: the key meeting with
 * its tracked checks (or the labelled untracked generic steps), then the
 * owner's own commitments in the same list, calendar items first. The
 * Calendar page's deterministic Prep stays there and distinct; no checkbox
 * is duplicated here for it.
 */
export function CommitmentCard({
  onOpenCalendar,
}: {
  onOpenCalendar?: ((meeting: MeetingTarget) => void) | undefined
}): JSX.Element | null {
  const [state, setState] = useState<State>({ status: 'loading' })
  const [draft, setDraft] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const load = useCallback(async (mode: KeyCommitmentMode) => {
    if (typeof window.desk.getKeyCommitment !== 'function') return
    setState((previous) => (previous.status === 'ready' ? previous : { status: 'loading' }))
    try {
      const result = await window.desk.getKeyCommitment(mode)
      if (!result.ok) {
        setState({ status: 'error', message: result.error.message })
        return
      }
      setState({ status: 'ready', data: result.data })
    } catch {
      setState({ status: 'error', message: 'The main process did not respond.' })
    }
  }, [])

  // First read is the one mount-time generation point besides Refresh.
  useEffect(() => {
    void load('ensure')
  }, [load])

  if (typeof window.desk.getKeyCommitment !== 'function') return null

  const runOwnerAction = async (action: () => Promise<{ ok: boolean }>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setActionError(null)
    try {
      const result = await action()
      if (!result.ok) {
        setActionError('That change could not be saved. Nothing was changed.')
        return
      }
      // Post-action reloads are cache-only: an owner click never triggers
      // another model call, even when the breakdown is an uncached fallback.
      await load('cache-only')
    } catch {
      setActionError('The main process did not respond.')
    } finally {
      setBusy(false)
    }
  }

  const toggleCalendar = async (idx: number, checked: boolean): Promise<void> => {
    if (state.status !== 'ready' || !state.data.meeting) return
    const eventId = state.data.meeting.uid
    setState({
      status: 'ready',
      data: {
        ...state.data,
        subtaskChecks: state.data.subtaskChecks.map((item) =>
          item.idx === idx ? { ...item, checked } : item,
        ),
        followupChecks: state.data.followupChecks.map((item) =>
          item.idx === idx ? { ...item, checked } : item,
        ),
        entries: state.data.entries.map((entry) =>
          entry.source === 'calendar' && entry.idx === idx ? { ...entry, checked } : entry,
        ),
      },
    })
    try {
      const result = await window.desk.setKeyCommitmentCheck({ eventId, idx, checked })
      if (!result.ok) {
        setActionError(result.error.message)
        await load('cache-only')
      }
    } catch {
      setActionError('The main process did not respond.')
      await load('cache-only')
    }
  }

  const submitAdd = (event: React.FormEvent): void => {
    event.preventDefault()
    const text = draft.trim()
    if (!text) return
    void runOwnerAction(async () => {
      const result = await window.desk.addCommitment({ text })
      if (result.ok) setDraft('')
      return result
    })
  }

  const submitEdit = (id: string): void => {
    const text = editDraft.trim()
    if (!text) return
    void runOwnerAction(async () => {
      const result = await window.desk.editCommitment({ id, text })
      if (result.ok) setEditingId(null)
      return result
    })
  }

  const ownerRow = (row: Commitment): JSX.Element => (
    <li key={row.id} className="flex flex-wrap items-center gap-2 py-1">
      <input
        type="checkbox"
        aria-label={row.text}
        checked={row.status === 'done'}
        disabled={busy}
        onChange={(event) => {
          if (row.status === 'active' && event.target.checked) {
            void runOwnerAction(() =>
              window.desk.setCommitmentStatus({ id: row.id, status: 'done' }),
            )
          } else if (row.status === 'done' && !event.target.checked) {
            void runOwnerAction(() => window.desk.reopenCommitment({ id: row.id }))
          }
        }}
      />
      {editingId === row.id ? (
        <>
          <input
            aria-label="Edit commitment"
            className="rounded-[var(--r-field)] border border-[var(--muted)] bg-[var(--surface)] px-2 py-1 text-sm"
            value={editDraft}
            maxLength={280}
            onChange={(event) => setEditDraft(event.target.value)}
          />
          <button
            type="button"
            className={SMALL_BUTTON}
            disabled={busy}
            onClick={() => submitEdit(row.id)}
          >
            Save
          </button>
          <button
            type="button"
            className={SMALL_BUTTON}
            disabled={busy}
            onClick={() => setEditingId(null)}
          >
            Cancel
          </button>
        </>
      ) : (
        <>
          <span>{row.text}</span>
          {row.status === 'active' ? (
            <>
              <button
                type="button"
                className={SMALL_BUTTON}
                disabled={busy}
                onClick={() => {
                  setEditingId(row.id)
                  setEditDraft(row.text)
                }}
              >
                Edit
              </button>
              <button
                type="button"
                className={SMALL_BUTTON}
                disabled={busy}
                onClick={() =>
                  void runOwnerAction(() =>
                    window.desk.setCommitmentStatus({ id: row.id, status: 'dismissed' }),
                  )
                }
              >
                Set aside
              </button>
            </>
          ) : (
            <button
              type="button"
              className={SMALL_BUTTON}
              disabled={busy}
              onClick={() =>
                void runOwnerAction(() => window.desk.reopenCommitment({ id: row.id }))
              }
            >
              Reopen
            </button>
          )}
        </>
      )}
    </li>
  )

  return (
    <section aria-label="Today's key commitment" data-commitment-card="true">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className={`${HEADING} mt-5`}>Today&apos;s key commitment</h2>
        <button
          type="button"
          className={SMALL_BUTTON}
          disabled={busy || state.status === 'loading'}
          onClick={() => void load('refresh')}
        >
          Refresh prep with AI
        </button>
      </div>
      <p className="m-0 text-xs text-[var(--muted)]">
        A refresh can send relevant meeting details to your configured AI provider.
      </p>
      {actionError ? (
        <p role="alert" className="m-0 mb-2 text-xs text-[var(--bad)]">
          {actionError}
        </p>
      ) : null}
      {state.status === 'loading' ? <p>Reading today&apos;s key commitment…</p> : null}
      {state.status === 'error' ? (
        <>
          <p role="alert">Today&apos;s key commitment could not be loaded. {state.message}</p>
          <button type="button" className={BUTTON} onClick={() => void load('ensure')}>
            Retry
          </button>
        </>
      ) : null}
      {state.status === 'ready' ? (
        <>
          {!state.data.connected ? (
            <p>Connect a calendar file to see today&apos;s key meeting here.</p>
          ) : state.data.meeting === null ? (
            <p>No timed meeting left today.</p>
          ) : (
            <>
              <p className="m-0 font-medium">
                {state.data.meeting.summary}{' '}
                <span className="text-[var(--muted)]">({meetingLine(state.data.meeting)})</span>
              </p>
              {onOpenCalendar ? (
                <button
                  type="button"
                  className={SMALL_BUTTON}
                  onClick={() => {
                    const meeting = state.data.meeting
                    if (meeting) onOpenCalendar({ uid: meeting.uid, startsAt: meeting.startsAt })
                  }}
                >
                  Open meeting in Calendar
                </button>
              ) : null}
              {state.data.breakdown?.fallback ? (
                <>
                  <p className="mt-2 mb-1 text-sm text-[var(--muted)]">
                    {KEY_COMMITMENT_FALLBACK_LABEL}
                  </p>
                  <ul className="m-0 pl-5">
                    {state.data.breakdown.subtasks.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <>
                  <p className="mt-1 text-xs text-[var(--muted)]">Calendar · tracked checks</p>
                  <ul className="m-0 pl-5">
                    {state.data.subtaskChecks.map((item) => (
                      <li key={item.idx}>
                        <label>
                          <input
                            type="checkbox"
                            aria-label={item.text}
                            checked={item.checked}
                            onChange={(event) =>
                              void toggleCalendar(item.idx, event.target.checked)
                            }
                          />{' '}
                          {item.text}
                        </label>
                      </li>
                    ))}
                    {state.data.followupChecks.map((item) => (
                      <li key={item.idx}>
                        <label>
                          <input
                            type="checkbox"
                            aria-label={item.text}
                            checked={item.checked}
                            onChange={(event) =>
                              void toggleCalendar(item.idx, event.target.checked)
                            }
                          />{' '}
                          {item.text}
                          {item.deadline ? ` (due ${item.deadline})` : ''}
                        </label>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
          <h3 className="mt-4 mb-1 text-sm font-semibold">
            Your commitments <span className="text-[var(--muted)]">· owner</span>
          </h3>
          {state.data.ownerError ? (
            <p role="alert" className="m-0 text-[var(--bad)]">
              Your commitments could not be read ({state.data.ownerError}). Nothing was changed.
            </p>
          ) : state.data.ownerCommitments.length === 0 &&
            state.data.setAsideCommitments.length === 0 ? (
            <p className="m-0 text-[var(--muted)]">No owner commitments yet.</p>
          ) : (
            <ul className="m-0 pl-2">
              {state.data.ownerCommitments.map(ownerRow)}
              {state.data.setAsideCommitments.map(ownerRow)}
            </ul>
          )}
          <form onSubmit={submitAdd} className="mt-3 flex flex-wrap items-center gap-2">
            <label htmlFor="commitment-add-text">New commitment</label>
            <input
              id="commitment-add-text"
              className="rounded-[var(--r-field)] border border-[var(--muted)] bg-[var(--surface)] px-2 py-1 text-sm"
              value={draft}
              maxLength={280}
              onChange={(event) => setDraft(event.target.value)}
            />
            <button type="submit" className={SMALL_BUTTON} disabled={busy || draft.trim() === ''}>
              Add commitment
            </button>
          </form>
        </>
      ) : null}
    </section>
  )
}
