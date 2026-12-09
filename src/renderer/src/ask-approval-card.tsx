import { type JSX, useState } from 'react'
import type { Proposal } from '../../shared/action'
import { notifyInboxChanged } from './inbox-refresh'

type CardState =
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
 */
export function AskApprovalCard({ proposal }: { proposal: Proposal }): JSX.Element {
  const [state, setState] = useState<CardState>('idle')
  const busy = state === 'pending'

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
    <section aria-label="Proposed action" className={CARD}>
      <p className="m-0 text-sm font-semibold text-[#f4f2ed]">{proposal.action}</p>
      <p className="m-0 text-sm text-[#a7a49d]">Item ID: {proposal.params.itemId}</p>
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
