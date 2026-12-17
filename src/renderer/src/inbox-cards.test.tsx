import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  InboxCard,
  InboxCardActionData,
  InboxCardActionResult,
} from '../../shared/inbox-cards'
import { InboxCardsSection } from './inbox-cards'
import { InboxView } from './inbox-view'

const card: InboxCard = {
  id: 'card-1',
  kind: 'suggestion',
  origin: 'sample',
  title: 'Sample data: tidy the note',
  body: 'Sample data: try the lifecycle.',
  actionLabel: 'Accept suggestion',
  status: 'waiting',
  createdAt: 1_700_000_000_000,
  windowHours: 24,
  notifiedAt: 1_700_000_000_000,
  dismissedAt: null,
  acceptedAt: null,
  draft: null,
  snoozedUntil: null,
  dedupeKey: null,
  meta: {},
  isNew: true,
  editable: true,
  primaryHref: null,
}

const dismissedCard: InboxCard = {
  ...card,
  id: 'card-2',
  title: 'Dismissed sample',
  status: 'dismissed',
  dismissedAt: 1_700_000_100_000,
  isNew: false,
}

const listInboxCards = vi.fn()
const acceptInboxCard = vi.fn()
const dismissInboxCard = vi.fn()
const editInboxCard = vi.fn()
const snoozeInboxCard = vi.fn()
const moreInfoInboxCard = vi.fn()
const restoreInboxCard = vi.fn()
const markInboxCardsSeen = vi.fn()
const receipt = '00000000-0000-4000-8000-000000000001'

const decided = (outcome: InboxCardActionData['outcome']): InboxCardActionResult => ({
  ok: true,
  data: { outcome, card, reason: null },
})

beforeEach(() => {
  vi.clearAllMocks()
  listInboxCards.mockResolvedValue({
    ok: true,
    data: {
      waiting: [card],
      dismissed: [dismissedCard],
      newSinceLooked: { count: 1, more: false, receipt },
    },
  })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      listInboxCards,
      acceptInboxCard: acceptInboxCard.mockResolvedValue(decided('decided')),
      dismissInboxCard: dismissInboxCard.mockResolvedValue(decided('decided')),
      editInboxCard: editInboxCard.mockResolvedValue(decided('edited')),
      snoozeInboxCard: snoozeInboxCard.mockResolvedValue(decided('snoozed')),
      moreInfoInboxCard: moreInfoInboxCard.mockResolvedValue(decided('more-info')),
      restoreInboxCard: restoreInboxCard.mockResolvedValue(decided('restored')),
      markInboxCardsSeen: markInboxCardsSeen.mockResolvedValue({
        ok: true,
        data: { acknowledged: true },
      }),
    },
  })
})

describe('InboxView mail arrival refresh', () => {
  it('re-reads the cards section on the existing mail-changed subscription', async () => {
    let mailListener: (() => void) | undefined
    const listInbox = vi.fn(async () => ({ ok: true as const, data: [] }))
    Object.defineProperty(window, 'desk', {
      configurable: true,
      value: {
        listInbox,
        listInboxCards,
        markInboxCardsSeen,
        onMailChanged: (listener: () => void) => {
          mailListener = listener
          return () => {}
        },
      },
    })
    render(<InboxView />)
    expect(await screen.findByText('Sample data: tidy the note')).toBeInTheDocument()
    const before = listInboxCards.mock.calls.length
    expect(before).toBeGreaterThan(0)
    // Mail arrival (today polled by SourceWatch) already bumps the inbox
    // revision in InboxView; the cards section is keyed by the same revision,
    // so it re-reads without any new event.
    act(() => mailListener?.())
    await waitFor(() => expect(listInboxCards.mock.calls.length).toBeGreaterThan(before))
  })
})

describe('InboxCardsSection', () => {
  it('renders the card with its New marker, Sample tag, origin and new-since line', async () => {
    render(<InboxCardsSection revision={0} />)
    expect(await screen.findByText('Sample data: tidy the note')).toBeInTheDocument()
    expect(screen.getByText('New')).toBeInTheDocument()
    expect(screen.getByText('sample · suggestion')).toBeInTheDocument()
    expect(screen.getByText('Sample')).toBeInTheDocument()
    expect(screen.getByText('1 new since you last looked.')).toBeInTheDocument()
    expect(screen.getByText('Dismissed sample')).toBeInTheDocument()
  })

  it('renders a mail digest body line per thread with no Edit and no dead link', async () => {
    const mailCard: InboxCard = {
      ...card,
      id: 'mail-card-1',
      kind: 'mail_digest',
      origin: 'mail',
      title: 'Mail digest: 2 threads active in the last 24 hours',
      body: 'First thread · Priya <priya@example.com> · 2 messages · 1h ago\nSecond thread · Omar <omar@example.com> · 1 message · 3h ago',
      actionLabel: 'Got it',
      editable: false,
      primaryHref: null,
    }
    listInboxCards.mockResolvedValue({
      ok: true,
      data: { waiting: [mailCard], dismissed: [], newSinceLooked: null },
    })
    render(<InboxCardsSection revision={0} />)
    expect(await screen.findByText(mailCard.title)).toBeInTheDocument()
    const article = screen.getByText(mailCard.title).closest('article')
    const bodyLine = article?.querySelector('p.whitespace-pre-line')
    expect(bodyLine?.textContent).toContain('First thread')
    expect(bodyLine?.textContent).toContain('Second thread')
    expect(screen.getByRole('button', { name: 'Got it' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Open' })).not.toBeInTheDocument()
  })

  it('renders a mail follow-up body line per thread with no Edit control', async () => {
    const followUpCard: InboxCard = {
      ...card,
      id: 'mail-followup-1',
      kind: 'mail_follow_up',
      origin: 'mail',
      title: 'Waiting on you: Waiting thread',
      body: 'Waiting thread\nPriya <priya@example.com> · 3d ago · 1 message',
      actionLabel: 'Handled',
      editable: false,
      primaryHref: null,
    }
    listInboxCards.mockResolvedValue({
      ok: true,
      data: { waiting: [followUpCard], dismissed: [], newSinceLooked: null },
    })
    render(<InboxCardsSection revision={0} />)
    expect(await screen.findByText(followUpCard.title)).toBeInTheDocument()
    const article = screen.getByText(followUpCard.title).closest('article')
    const bodyLine = article?.querySelector('p.whitespace-pre-line')
    expect(bodyLine?.textContent).toContain('Waiting thread')
    expect(bodyLine?.textContent).toContain('Priya <priya@example.com>')
    expect(bodyLine?.textContent).toContain('3d ago')
    expect(screen.getByRole('button', { name: 'Handled' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Open' })).not.toBeInTheDocument()
  })

  it('accepts through the bridge with the content-free id', async () => {
    render(<InboxCardsSection revision={0} />)
    await screen.findByText('Sample data: tidy the note')
    fireEvent.click(screen.getByRole('button', { name: 'Accept suggestion' }))
    await waitFor(() => expect(acceptInboxCard).toHaveBeenCalledWith({ id: 'card-1' }))
  })

  it('edits a bounded draft and snoozes for an hour through the bridge', async () => {
    render(<InboxCardsSection revision={0} />)
    await screen.findByText('Sample data: tidy the note')
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText(/Your draft/), { target: { value: 'My wording' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await waitFor(() =>
      expect(editInboxCard).toHaveBeenCalledWith({ id: 'card-1', draft: 'My wording' }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Snooze 1 hour' }))
    await waitFor(() =>
      expect(snoozeInboxCard).toHaveBeenCalledWith({ id: 'card-1', until: 'hour' }),
    )
  })

  it('restores a dismissed card from the shelf', async () => {
    render(<InboxCardsSection revision={0} />)
    await screen.findByText('Dismissed sample')
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(restoreInboxCard).toHaveBeenCalledWith({ id: 'card-2' }))
  })

  it('keeps the new-since count under StrictMode double-effect mount', async () => {
    render(
      <StrictMode>
        <InboxCardsSection revision={0} />
      </StrictMode>,
    )
    expect(await screen.findByText('1 new since you last looked.')).toBeInTheDocument()
    await waitFor(() => expect(markInboxCardsSeen).toHaveBeenCalledExactlyOnceWith({ receipt }))
  })

  it('acknowledges only the committed count, leaving a delayed discarded read untouched', async () => {
    let deliver = (result: unknown): void => {
      void result
    }
    const stale = new Promise((resolve) => {
      deliver = resolve
    })
    const currentReceipt = '00000000-0000-4000-8000-000000000002'
    listInboxCards.mockReturnValueOnce(stale).mockResolvedValueOnce({
      ok: true,
      data: {
        waiting: [card],
        dismissed: [],
        newSinceLooked: { count: 999, more: true, receipt: currentReceipt },
      },
    })
    const view = render(<InboxCardsSection revision={0} />)
    view.rerender(<InboxCardsSection revision={1} />)
    expect(await screen.findByText('999+ new since you last looked.')).toBeVisible()
    await act(async () =>
      deliver({
        ok: true,
        data: {
          waiting: [card],
          dismissed: [],
          newSinceLooked: { count: 1, more: false, receipt },
        },
      }),
    )
    expect(screen.getByText('999+ new since you last looked.')).toBeVisible()
    expect(markInboxCardsSeen).toHaveBeenCalledExactlyOnceWith({ receipt: currentReceipt })
  })

  it('shows a replay refusal reason in plain words', async () => {
    acceptInboxCard.mockResolvedValue({
      ok: true,
      data: {
        outcome: 'already-decided',
        card,
        reason: 'That suggestion has already been decided.',
      },
    })
    render(<InboxCardsSection revision={0} />)
    await screen.findByText('Sample data: tidy the note')
    fireEvent.click(screen.getByRole('button', { name: 'Accept suggestion' }))
    expect(await screen.findByText('That suggestion has already been decided.')).toBeInTheDocument()
  })
})
