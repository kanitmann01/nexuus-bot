import { type JSX, useEffect, useState } from 'react'
import type { Proposal } from '../../shared/action'
import { notifyInboxChanged } from './inbox-refresh'

export type CardState =
  | 'idle'
  | 'pending'
  | 'executed'
  | 'cancelled'
  | 'dismissed'
  | 'unavailable'
  | 'failed'
  | 'unknown'

const COPY: Record<Exclude<CardState, 'idle' | 'pending'>, string> = {
  executed: 'Marked as read',
  cancelled: 'Cancelled; nothing changed',
  dismissed: 'Dismissed; nothing changed',
  unavailable: 'This proposal is no longer available',
  failed: 'The action could not be completed',
  unknown: 'Outcome unknown; check the inbox',
}

/** Human copy for the closed action set; the protocol id stays internal. */
const ACTION_LABELS: Record<Proposal['action'], string> = {
  'inbox.mark_read': 'Mark inbox item as read',
}

/** The inbox title lookup: the ids are only a fallback when no lookup exists. */
type TitleLookup =
  | { status: 'unavailable' }
  | { status: 'loading' }
  | { status: 'hit'; title: string }
  | { status: 'miss' }

const CARD =
  'flex max-w-[620px] flex-col gap-2 rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'
const BUTTON =
  'cursor-pointer rounded-lg border border-[var(--rule)] bg-[var(--surface-3)] px-3 py-1.5 text-sm text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-50'
const QUIET_BUTTON =
  'cursor-pointer rounded-lg border border-[var(--rule)] bg-transparent px-3 py-1.5 text-sm text-[var(--text-2)] disabled:cursor-not-allowed disabled:opacity-50'

/**
 * One proposed action. The card is never authority: Approve only asks main for
 * its native confirmation, and Dismiss cancels the proposal. It performs no
 * effect on arrival or render, and every terminal state drops both controls.
 *
 * `state`/`onStateChange` let the owning conversation store keep the outcome
 * across a view switch; a standalone card falls back to local state.
 */
export function AskApprovalCard({
  proposal,
  state: ownedState,
  onStateChange,
}: {
  proposal: Proposal
  state?: CardState
  onStateChange?: (state: CardState) => void
}): JSX.Element {
  const [localState, setLocalState] = useState<CardState>('idle')
  const [titleLookup, setTitleLookup] = useState<TitleLookup>(() =>
    typeof window.desk?.listInbox === 'function'
      ? { status: 'loading' }
      : { status: 'unavailable' },
  )
  const state = ownedState ?? localState
  const setState = (next: CardState): void => {
    if (onStateChange) onStateChange(next)
    else setLocalState(next)
  }
  const busy = state === 'pending'
  const itemId = proposal.params.itemId

  // Prefer the inbox title the user already knows; the opaque ids are only a
  // fallback for a card rendered without inbox access (or a missing item).
  useEffect(() => {
    const listInbox = window.desk?.listInbox
    if (typeof listInbox !== 'function') return
    let alive = true
    setTitleLookup({ status: 'loading' })
    void Promise.resolve(listInbox.call(window.desk))
      .then((result) => {
        if (!alive) return
        if (!result.ok) {
          setTitleLookup({ status: 'unavailable' })
          return
        }
        const item = result.data.find((entry) => entry.id === itemId)
        setTitleLookup(item ? { status: 'hit', title: item.title } : { status: 'miss' })
      })
      .catch(() => {
        if (alive) setTitleLookup({ status: 'unavailable' })
      })
    return () => {
      alive = false
    }
  }, [itemId])

  const approve = async (): Promise<void> => {
    if (state !== 'idle') return
    setState('pending')
    try {
      const result = await window.desk.approveAction({
        proposalId: proposal.proposalId,
        payloadHash: proposal.payloadHash,
      })
      if (!result.ok) {
        setState(result.error.code === 'ACTION_UNAVAILABLE' ? 'unavailable' : 'failed')
        return
      }
      setState(result.data.status)
      if (result.data.status === 'executed') notifyInboxChanged()
    } catch {
      setState('unknown')
    }
  }

  const dismiss = async (): Promise<void> => {
    if (state !== 'idle') return
    setState('pending')
    try {
      const result = await window.desk.dismissAction({
        proposalId: proposal.proposalId,
        payloadHash: proposal.payloadHash,
      })
      if (!result.ok) {
        setState(result.error.code === 'ACTION_UNAVAILABLE' ? 'unavailable' : 'failed')
        return
      }
      setState(result.data.status)
    } catch {
      setState('unknown')
    }
  }

  return (
    <section aria-label="Proposed action" aria-busy={busy} className={CARD}>
      <p className="m-0 text-sm font-semibold text-[var(--text)]">
        {ACTION_LABELS[proposal.action]}
      </p>
      {/* The protocol id and target id stay in the DOM as inert metadata: the #41
          locked contract pins them, while the human label above is what users read. */}
      {titleLookup.status === 'hit' ? (
        <p className="m-0 text-sm text-[var(--text-2)]">{titleLookup.title}</p>
      ) : titleLookup.status === 'loading' ? (
        <p
          aria-hidden="true"
          className="m-0 h-4 w-40 animate-pulse motion-reduce:animate-none rounded bg-[var(--rule)]"
        />
      ) : titleLookup.status === 'miss' ? (
        <p className="m-0 text-sm text-[var(--text-2)]">This item is no longer in your inbox</p>
      ) : (
        <p className="m-0 flex flex-wrap gap-x-2 text-xs text-[var(--faint)]">
          <code>{proposal.action}</code>
          <span>Item ID: {itemId}</span>
        </p>
      )}
      {busy ? (
        <p role="status" className="m-0 text-sm text-[var(--text-2)]">
          Waiting for confirmation…
        </p>
      ) : null}
      {state === 'idle' || state === 'pending' ? (
        <div className="flex gap-2">
          <button type="button" className={BUTTON} disabled={busy} onClick={() => void approve()}>
            Approve
          </button>
          <button
            type="button"
            className={QUIET_BUTTON}
            disabled={busy}
            onClick={() => void dismiss()}
          >
            Dismiss
          </button>
        </div>
      ) : (
        <p role="status" className="m-0 text-sm text-[var(--text-2)]">
          {COPY[state]}
        </p>
      )}
    </section>
  )
}
