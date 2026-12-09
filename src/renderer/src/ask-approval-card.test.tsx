// RED tests for #41 "Approval card for proposed actions" - the renderer card.
// Contract source: issue #41's newest (settled pre-build review) comment, then
// spec-41-interfaces.md "Card and user-visible states". The card is renderer-owned and never authority:
// it shows inert text, the only controls are Approve and Dismiss, and a refusal must not look like success.
//
// ASSUMED:
//   ./ask-approval-card exports AskApprovalCard({ proposal }); it calls
//     window.desk.approveAction({ proposalId, payloadHash }) and window.desk.dismissAction(same shape).
//   ./ask-view subscribes to window.desk.onActionProposed and renders the card only for the answer whose
//     requestId matches the proposal and whose state is complete.
//   UI copy is the spec's: Marked as read / Cancelled; nothing changed / Dismissed; nothing changed /
//     This proposal is no longer available.
// The card module loads through a variable path, so a missing module fails each test, not collection.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentType } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AskView } from './ask-view'

type Proposal = {
  proposalId: string
  requestId: string
  action: string
  params: { itemId: string }
  payloadHash: string
}
type Envelope =
  | { ok: true; data: { proposalId: string; status: 'executed' | 'cancelled' | 'dismissed' } }
  | { ok: false; error: { code: string; message: string } }

const cardPath = './ask-approval-card'
const loadCard = async (): Promise<ComponentType<{ proposal: Proposal }>> => {
  const module = (await import(/* @vite-ignore */ cardPath)) as {
    AskApprovalCard: ComponentType<{ proposal: Proposal }>
  }
  return module.AskApprovalCard
}

const uuid = '00000000-0000-4000-8000-000000000001'
const hash = 'a'.repeat(64)
const proposal = (overrides: Partial<Proposal> = {}): Proposal => ({
  proposalId: uuid,
  requestId: uuid,
  action: 'inbox.mark_read',
  params: { itemId: 'welcome' },
  payloadHash: hash,
  ...overrides,
})

const defer = <T,>(): { promise: Promise<T>; resolve(value: T): void } => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const approveAction = vi.fn<(request: unknown) => Promise<Envelope>>()
const dismissAction = vi.fn<(request: unknown) => Promise<Envelope>>()
const startAsk = vi.fn<(r: { requestId: string; question: string }) => Promise<unknown>>(
  () => new Promise(() => {}),
)
const cancelAsk = vi.fn(async () => ({ ok: true, data: { requestId: uuid, cancelled: true } }))
const askListeners = new Set<(event: unknown) => void>()
const proposalListeners = new Set<(event: unknown) => void>()
const onAskEvent = vi.fn((listener: (event: unknown) => void) => {
  askListeners.add(listener)
  return () => void askListeners.delete(listener)
})
const onActionProposed = vi.fn((listener: (event: unknown) => void) => {
  proposalListeners.add(listener)
  return () => void proposalListeners.delete(listener)
})

beforeEach(() => {
  approveAction.mockReset().mockResolvedValue({
    ok: true,
    data: { proposalId: uuid, status: 'executed' },
  })
  dismissAction.mockReset().mockResolvedValue({
    ok: true,
    data: { proposalId: uuid, status: 'dismissed' },
  })
  startAsk.mockClear()
  cancelAsk.mockClear()
  onAskEvent.mockClear()
  onActionProposed.mockClear()
  askListeners.clear()
  proposalListeners.clear()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { startAsk, cancelAsk, onAskEvent, onActionProposed, approveAction, dismissAction },
  })
})

const renderCard = async (value: Proposal) => {
  const Card = await loadCard()
  return render(<Card proposal={value} />)
}
const buttons = () => screen.queryAllByRole('button')
const button = (name: RegExp) => screen.getByRole('button', { name })

describe('AskApprovalCard', () => {
  it('shows the action and the full id as inert text and only Approve/Dismiss controls', async () => {
    // pins: arrival/render has no effect, and model/renderer text cannot inject markup
    const itemId = '<img src=x onerror="window.pwned=1">'
    const { container } = await renderCard(proposal({ params: { itemId } }))
    expect(screen.getByText('inbox.mark_read')).toBeInTheDocument()
    expect(
      screen.getByText(new RegExp(itemId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))),
    ).toBeInTheDocument()
    expect(container.querySelector('img')).toBeNull()
    expect((window as Window & { pwned?: unknown }).pwned).toBeUndefined()
    expect(buttons().map((element) => element.textContent)).toEqual(['Approve', 'Dismiss'])
    expect(approveAction).not.toHaveBeenCalled()
    expect(dismissAction).not.toHaveBeenCalled()
  })

  it('disables both controls while an approve is in flight and refuses a second invoke', async () => {
    // pins: a double click cannot issue two approvals/dialogs
    const pending = defer<Envelope>()
    approveAction.mockReturnValueOnce(pending.promise)
    await renderCard(proposal())
    fireEvent.click(button(/approve/i))
    expect(approveAction).toHaveBeenCalledTimes(1)
    expect(approveAction).toHaveBeenCalledWith({ proposalId: uuid, payloadHash: hash })
    for (const element of buttons()) expect(element).toBeDisabled()
    fireEvent.click(button(/approve/i))
    fireEvent.click(button(/dismiss/i))
    expect(approveAction).toHaveBeenCalledTimes(1)
    expect(dismissAction).not.toHaveBeenCalled()
    await act(async () =>
      pending.resolve({ ok: true, data: { proposalId: uuid, status: 'executed' } }),
    )
  })

  it('surfaces ACTION_UNAVAILABLE as a resolved-but-not-executed card, never success', async () => {
    // pins: a stale/mutated/replayed refusal is not presented as "Marked as read"
    approveAction.mockResolvedValueOnce({
      ok: false,
      error: { code: 'ACTION_UNAVAILABLE', message: 'This proposal is no longer available' },
    })
    await renderCard(proposal())
    fireEvent.click(button(/approve/i))
    expect(await screen.findByText(/This proposal is no longer available/)).toBeInTheDocument()
    expect(screen.queryByText(/Marked as read/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /approve|dismiss/i })).not.toBeInTheDocument()
  })

  it.each([
    ['executed', 'Approve', /Marked as read/], // pins: success is only a committed execution
    ['cancelled', 'Approve', /Cancelled; nothing changed/], // pins: native no is not success
    ['dismissed', 'Dismiss', /Dismissed; nothing changed/], // pins: dismissal is not execution
  ] as const)(
    'reports the %s outcome and leaves no action button',
    async (status, control, copy) => {
      // pins: every terminal state is distinct and offers no retry-approve control
      if (status === 'cancelled')
        approveAction.mockResolvedValueOnce({ ok: true, data: { proposalId: uuid, status } })
      if (status === 'dismissed')
        dismissAction.mockResolvedValueOnce({ ok: true, data: { proposalId: uuid, status } })
      await renderCard(proposal())
      fireEvent.click(button(control === 'Approve' ? /approve/i : /dismiss/i))
      expect(await screen.findByText(copy)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /approve|dismiss/i })).not.toBeInTheDocument()
    },
  )
})

const answers = () => [...document.querySelectorAll<HTMLElement>('[data-answer-state]')]
const answer = (index: number) => within(answers()[index] as HTMLElement)
const hasCard = (index: number) =>
  answer(index).queryByRole('button', { name: /approve/i }) !== null
const ask = async (question: string) => {
  const input = screen.getByRole('textbox', { name: /ask/i }) as HTMLInputElement
  fireEvent.change(input, { target: { value: question } })
  await act(async () => void fireEvent.submit(input.closest('form') as HTMLFormElement))
}
const idOf = (n: number) => startAsk.mock.calls[n - 1]?.[0].requestId as string
const emitAsk = async (requestId: string, event: Record<string, unknown>) =>
  act(async () => {
    for (const listener of [...askListeners]) listener({ requestId, ...event })
  })
const emitProposal = async (value: Proposal) =>
  act(async () => {
    for (const listener of [...proposalListeners]) listener(value)
  })

describe('AskView integration', () => {
  it('renders no card for a plain answer with no proposal', async () => {
    // pins: an ordinary answer never shows an action affordance
    render(<AskView />)
    await ask('q')
    await emitAsk(idOf(1), { seq: 0, type: 'chunk', text: 'plain answer' })
    await emitAsk(idOf(1), { seq: 1, type: 'end', reason: 'complete', sources: [] })
    expect(answers()).toHaveLength(1)
    expect(hasCard(0)).toBe(false)
  })

  it('renders the card only after the answer is complete', async () => {
    // pins: a proposal cannot appear while the answer is still streaming
    render(<AskView />)
    await ask('q')
    await emitAsk(idOf(1), { seq: 0, type: 'chunk', text: 'answer' })
    await emitProposal(proposal({ requestId: idOf(1) }))
    expect(hasCard(0)).toBe(false)
    await emitAsk(idOf(1), { seq: 1, type: 'end', reason: 'complete', sources: [] })
    await emitProposal(proposal({ requestId: idOf(1) }))
    expect(hasCard(0)).toBe(true)
  })

  it('never renders a proposal for a different request id in this answer', async () => {
    // pins: a stale proposal cannot resurrect a card after a newer invocation
    render(<AskView />)
    await ask('first')
    const first = idOf(1)
    await emitAsk(first, { seq: 0, type: 'end', reason: 'complete', sources: [] })
    await ask('second')
    const second = idOf(2)
    await emitAsk(second, { seq: 0, type: 'end', reason: 'complete', sources: [] })
    expect(answers()).toHaveLength(2)
    await emitProposal(proposal({ requestId: first }))
    expect(screen.queryByRole('button', { name: /approve/i })).not.toBeInTheDocument()
    await emitProposal(proposal({ requestId: second }))
    expect(hasCard(1)).toBe(true)
    expect(hasCard(0)).toBe(false)
  })
})
