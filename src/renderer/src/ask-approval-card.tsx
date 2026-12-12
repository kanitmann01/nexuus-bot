import { type JSX, useEffect, useState } from 'react'
import { extractAddress, MAIL_PREVIEW_MAX, type Proposal } from '../../shared/action'
import type { Commitment } from '../../shared/commitment'
import type { InboxItem, IpcResult } from '../../shared/ipc-contract'
import { notifyInboxChanged } from './inbox-refresh'

export type CardState =
  | 'idle'
  | 'pending'
  | 'executed'
  | 'saved'
  | 'cancelled'
  | 'dismissed'
  | 'unavailable'
  | 'failed'
  | 'unknown'

const COPY: Record<Exclude<CardState, 'idle' | 'pending' | 'executed'>, string> = {
  saved: 'Draft saved, but your mail app did not open',
  cancelled: 'Cancelled; nothing changed',
  dismissed: 'Dismissed; nothing changed',
  unavailable: 'This proposal is no longer available',
  failed: 'The action could not be completed',
  unknown: 'Outcome unknown; check the inbox',
}

/** What a committed execution says, in the words of the thing it changed. */
const executedCopy = (action: Proposal['action']): string => {
  if (action === 'commitment.add') return 'Commitment added'
  if (action === 'commitment.complete') return 'Commitment finished'
  if (action === 'commitment.dismiss') return 'Commitment set aside'
  if (action === 'mail.send') return 'Draft opened in your mail app'
  if (action === 'mail.reply') return 'Reply draft opened in your mail app'
  if (action === 'mail.file') return 'Filed as handled'
  return 'Marked as read'
}

const copyFor = (state: CardState, action: Proposal['action']): string => {
  if (state === 'executed') return executedCopy(action)
  if (state === 'idle' || state === 'pending') return ''
  return COPY[state]
}

/** Human copy for the closed action set; the protocol id stays internal. */
const ACTION_LABELS: Record<Proposal['action'], string> = {
  'inbox.mark_read': 'Mark inbox item as read',
  'commitment.add': 'Add a commitment',
  'commitment.complete': 'Finish a commitment',
  'commitment.dismiss': 'Set a commitment aside',
  'mail.send': 'Draft an email',
  'mail.reply': 'Prepare a reply',
  'mail.file': 'File a thread as handled',
}

type Target =
  | { readonly kind: 'inbox'; readonly id: string }
  | { readonly kind: 'commitment'; readonly id: string }
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'mail'; readonly to: string; readonly subject: string; readonly body: string }

const targetOf = (proposal: Proposal): Target => {
  switch (proposal.action) {
    case 'inbox.mark_read':
      return { kind: 'inbox', id: proposal.params.itemId }
    case 'commitment.add':
      return { kind: 'text', text: proposal.params.text }
    case 'commitment.complete':
    case 'commitment.dismiss':
      return { kind: 'commitment', id: proposal.params.commitmentId }
    case 'mail.send':
      return {
        kind: 'mail',
        // The one bare address, exactly what the file and the compose link carry.
        to: extractAddress(proposal.params.to) ?? proposal.params.to,
        subject: proposal.params.subject,
        body: proposal.params.body,
      }
    case 'mail.reply':
    case 'mail.file':
      return { kind: 'inbox', id: proposal.params.itemId }
  }
}

/** The body up to the card's bound, cut by code point and marked with one ellipsis. */
const previewOf = (body: string): string => {
  const points = Array.from(body)
  return points.length <= MAIL_PREVIEW_MAX ? body : `${points.slice(0, MAIL_PREVIEW_MAX).join('')}…`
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
  const [draftMissed, setDraftMissed] = useState(false)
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
  const target = targetOf(proposal)
  const targetKey =
    target.kind === 'text' ? target.text : target.kind === 'mail' ? target.to : target.id

  // Prefer the title the user already knows; the opaque ids are only a fallback
  // for a card rendered without the matching list (or a missing entry).
  useEffect(() => {
    if (target.kind === 'mail') return
    if (target.kind === 'text') {
      setTitleLookup({ status: 'hit', title: targetKey })
      return
    }
    const hasList =
      target.kind === 'inbox'
        ? typeof window.desk?.listInbox === 'function'
        : typeof window.desk?.listCommitments === 'function'
    if (!hasList) return
    let alive = true
    setTitleLookup({ status: 'loading' })
    const apply = (result: IpcResult<readonly (InboxItem | Commitment)[]>): void => {
      if (!alive) return
      if (!result.ok) {
        setTitleLookup({ status: 'unavailable' })
        return
      }
      const entry = result.data.find((row) => row.id === targetKey)
      if (entry === undefined) {
        setTitleLookup({ status: 'miss' })
        return
      }
      setTitleLookup({ status: 'hit', title: 'title' in entry ? entry.title : entry.text })
    }
    const request =
      target.kind === 'inbox' ? window.desk.listInbox() : window.desk.listCommitments()
    void request.then(apply).catch(() => {
      if (alive) setTitleLookup({ status: 'unavailable' })
    })
    return () => {
      alive = false
    }
  }, [target.kind, targetKey])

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

  const showDraft = async (): Promise<void> => {
    try {
      const result = await window.desk.showDraft({ proposalId: proposal.proposalId })
      setDraftMissed(!(result.ok && result.data.shown))
    } catch {
      setDraftMissed(true)
    }
  }

  return (
    <section aria-label="Proposed action" aria-busy={busy} className={CARD}>
      <p className="m-0 text-sm font-semibold text-[var(--text)]">
        {ACTION_LABELS[proposal.action]}
      </p>
      {/* The protocol id and target id stay in the DOM as inert metadata: the #41
          locked contract pins them, while the human label above is what users read. */}
      {target.kind === 'mail' ? (
        <div className="flex flex-col gap-1 text-sm text-[var(--text-2)]">
          <p className="m-0 break-words whitespace-pre-wrap">To: {target.to}</p>
          <p className="m-0 break-words whitespace-pre-wrap">Subject: {target.subject}</p>
          <p className="m-0 break-words whitespace-pre-wrap">{previewOf(target.body)}</p>
        </div>
      ) : titleLookup.status === 'hit' ? (
        <p className="m-0 text-sm text-[var(--text-2)]">{titleLookup.title}</p>
      ) : titleLookup.status === 'loading' ? (
        <p
          aria-hidden="true"
          className="m-0 h-4 w-40 animate-pulse motion-reduce:animate-none rounded bg-[var(--rule)]"
        />
      ) : titleLookup.status === 'miss' ? (
        <p className="m-0 text-sm text-[var(--text-2)]">
          {target.kind === 'inbox'
            ? 'This item is no longer in your inbox'
            : 'This commitment is no longer on your desk'}
        </p>
      ) : (
        <p className="m-0 flex flex-wrap gap-x-2 text-xs text-[var(--muted)]">
          <code>{proposal.action}</code>
          <span>
            {target.kind === 'inbox'
              ? 'Item ID'
              : target.kind === 'commitment'
                ? 'Commitment ID'
                : 'Commitment'}
            : {targetKey}
          </span>
        </p>
      )}
      {proposal.action === 'mail.reply' ? (
        <div className="flex flex-col gap-1 text-sm text-[var(--text-2)]">
          <p className="m-0 break-words whitespace-pre-wrap">To: {proposal.reply.to}</p>
          <p className="m-0 break-words whitespace-pre-wrap">Subject: {proposal.reply.subject}</p>
          <p className="m-0 break-words whitespace-pre-wrap">{previewOf(proposal.params.body)}</p>
        </div>
      ) : null}
      {proposal.action === 'mail.file' ? (
        <p className="m-0 text-sm text-[var(--text-2)]">
          The item leaves your inbox and will not come back.
        </p>
      ) : null}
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
        <>
          <p role="status" className="m-0 text-sm text-[var(--text-2)]">
            {copyFor(state, proposal.action)}
          </p>
          {/* A path may be registered whatever the outcome (a failed receipt insert
              still saved a draft, and a duplicate receipt reports unavailable),
              so the button is offered after any approval attempt; showDraft
              answers shown:false when nothing is registered. */}
          {(state === 'executed' ||
            state === 'saved' ||
            state === 'failed' ||
            state === 'unknown' ||
            state === 'unavailable') &&
          (proposal.action === 'mail.send' || proposal.action === 'mail.reply') ? (
            <button type="button" className={QUIET_BUTTON} onClick={() => void showDraft()}>
              Show draft
            </button>
          ) : null}
          {draftMissed ? (
            <p role="status" className="m-0 text-sm text-[var(--text-2)]">
              The draft file could not be shown
            </p>
          ) : null}
        </>
      )}
    </section>
  )
}
