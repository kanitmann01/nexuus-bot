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

const CARD =
  'flex max-w-[620px] flex-col gap-2 rounded-[14px] border border-[#23252a] bg-[#121316] px-6 py-[22px]'
const BUTTON =
  'cursor-pointer rounded-lg border border-[#2c2f35] bg-[#1d2025] px-3 py-1.5 text-sm text-[#e8e6e1] disabled:cursor-not-allowed disabled:opacity-50'
const QUIET_BUTTON =
  'cursor-pointer rounded-lg border border-[#2c2f35] bg-transparent px-3 py-1.5 text-sm text-[#a7a49d] disabled:cursor-not-allowed disabled:opacity-50'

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
  const [itemTitle, setItemTitle] = useState<string | null>(null)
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
    void Promise.resolve(listInbox.call(window.desk))
      .then((result) => {
        if (!alive || !result.ok) return
        setItemTitle(result.data.find((item) => item.id === itemId)?.title ?? null)
      })
      .catch(() => {})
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
      <p className="m-0 text-sm font-semibold text-[#f4f2ed]">{ACTION_LABELS[proposal.action]}</p>
      {/* The protocol id and target id stay in the DOM as inert metadata: the #41
          locked contract pins them, while the human label above is what users read. */}
      {itemTitle ? (
        <p className="m-0 text-sm text-[#a7a49d]">{itemTitle}</p>
      ) : (
        <p className="m-0 flex flex-wrap gap-x-2 text-xs text-[#6c6a65]">
          <code>{proposal.action}</code>
          <span>Item ID: {itemId}</span>
        </p>
      )}
      {busy ? (
        <p role="status" className="m-0 text-sm text-[#a7a49d]">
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
        <p role="status" className="m-0 text-sm text-[#a7a49d]">
          {COPY[state]}
        </p>
      )}
    </section>
  )
}
