import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Commitment } from '../../shared/commitment'
import { type KeyCommitment, keyCommitmentCheckTargetSchema } from '../../shared/key-commitment'
import { CommitmentCard } from './commitment-card'

const owner = (overrides: Partial<Commitment> = {}): Commitment => ({
  id: '11111111-1111-4111-8111-111111111111',
  text: 'Book the review room',
  status: 'active',
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
})

const target = (item: string, revision = 'a') =>
  keyCommitmentCheckTargetSchema.parse({
    planRevision: revision.repeat(64),
    itemId: item.repeat(64),
  })

const tracked = (overrides: Partial<KeyCommitment> = {}): KeyCommitment => ({
  connected: true,
  meeting: {
    uid: 'evt-1',
    summary: 'Budget review',
    startsAt: 1_772_614_000_000,
    endsAt: null,
    attendeeCount: 0,
  },
  breakdown: {
    subtasks: ['Read the pack'],
    followups: [{ text: 'Send numbers', deadline: 'tomorrow' }],
    fallback: false,
  },
  subtaskChecks: [
    { idx: 0, text: 'Read the pack', deadline: '', checked: false, target: target('b') },
  ],
  followupChecks: [
    { idx: 3, text: 'Send numbers', deadline: 'tomorrow', checked: true, target: target('c') },
  ],
  needsCheckReview: false,
  entries: [],
  ownerCommitments: [owner()],
  setAsideCommitments: [],
  ownerError: null,
  ...overrides,
})

const desk = {
  getKeyCommitment: vi.fn(),
  setKeyCommitmentCheck: vi.fn(),
  addCommitment: vi.fn(),
  editCommitment: vi.fn(),
  setCommitmentStatus: vi.fn(),
  reopenCommitment: vi.fn(),
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: desk,
  })
  desk.getKeyCommitment.mockResolvedValue({ ok: true, data: tracked() })
  desk.setKeyCommitmentCheck.mockResolvedValue({ ok: true, data: { saved: true } })
  desk.addCommitment.mockResolvedValue({
    ok: true,
    data: owner({ id: '22222222-2222-4222-8222-222222222222', text: 'New thing' }),
  })
  desk.editCommitment.mockResolvedValue({ ok: true, data: owner({ text: 'Edited thing' }) })
  desk.setCommitmentStatus.mockResolvedValue({ ok: true, data: owner({ status: 'done' }) })
  desk.reopenCommitment.mockResolvedValue({ ok: true, data: owner() })
})

describe('CommitmentCard', () => {
  it('opens the source meeting by occurrence, without sending its contents or regenerating', async () => {
    const onOpenCalendar = vi.fn()
    render(<CommitmentCard onOpenCalendar={onOpenCalendar} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open meeting in Calendar' }))
    expect(onOpenCalendar).toHaveBeenCalledWith({ uid: 'evt-1', startsAt: 1_772_614_000_000 })
    expect(desk.getKeyCommitment).toHaveBeenCalledTimes(1)
  })

  it('shows the key meeting with tracked checkboxes and owner commitments', async () => {
    render(<CommitmentCard />)
    expect(await screen.findByText(/Budget review/)).toBeTruthy()
    const subtask = screen.getByLabelText('Read the pack')
    expect(subtask).toBeTruthy()
    expect((screen.getByLabelText('Send numbers') as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('Book the review room')).toBeTruthy()
    expect(screen.getByText(/owner/)).toBeTruthy()

    fireEvent.click(subtask)
    expect(desk.setKeyCommitmentCheck).toHaveBeenCalledWith({
      ...target('b'),
      checked: true,
    })
  })

  it('reloads the current plan after a stale click without replaying it or generating prep', async () => {
    desk.setKeyCommitmentCheck.mockResolvedValue({
      ok: false,
      error: { code: 'CALENDAR_UNAVAILABLE', message: 'Calendar prep changed' },
    })
    desk.getKeyCommitment.mockResolvedValueOnce({ ok: true, data: tracked() })
    desk.getKeyCommitment.mockResolvedValueOnce({
      ok: true,
      data: tracked({
        subtaskChecks: [
          {
            idx: 0,
            text: 'Review the decision',
            deadline: '',
            checked: false,
            target: target('f', 'd'),
          },
        ],
      }),
    })
    render(<CommitmentCard />)
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Read the pack' }))
    expect(await screen.findByRole('checkbox', { name: 'Review the decision' })).not.toBeChecked()
    expect(desk.getKeyCommitment.mock.calls).toEqual([['ensure'], ['cache-only']])
    expect(desk.setKeyCommitmentCheck.mock.calls).toEqual([[{ ...target('b'), checked: true }]])
  })

  it('shows unverified older marks as a review cue, not a completion', async () => {
    desk.getKeyCommitment.mockResolvedValue({
      ok: true,
      data: tracked({
        needsCheckReview: true,
        subtaskChecks: [
          { idx: 0, text: 'Duplicate agenda step', deadline: '', checked: false, target: null },
        ],
      }),
    })
    render(<CommitmentCard />)
    const duplicate = await screen.findByRole('checkbox', { name: 'Duplicate agenda step' })
    expect(duplicate).toBeDisabled()
    expect(duplicate).not.toBeChecked()
    expect(
      screen.getByText(/Older checkmarks weren.t carried over.*Review these steps/),
    ).toBeVisible()
    expect(desk.setKeyCommitmentCheck).not.toHaveBeenCalled()
  })

  it('keeps the historical note but stops asking for review once the last check is saved', async () => {
    let save = (_result: { ok: true; data: { saved: boolean } }): void => {}
    desk.getKeyCommitment.mockResolvedValue({ ok: true, data: tracked({ needsCheckReview: true }) })
    desk.setKeyCommitmentCheck.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          save = resolve
        }),
    )
    render(<CommitmentCard />)
    const task = await screen.findByRole('checkbox', { name: 'Read the pack' })
    expect(screen.getByText(/Review these steps/)).toBeVisible()
    fireEvent.click(task)
    expect(task).toBeChecked()
    expect(screen.getByText(/Review these steps/)).toBeVisible()
    save({ ok: true, data: { saved: true } })
    expect(await screen.findByText(/^Older checkmarks weren.t carried over\.$/)).toBeVisible()
    expect(screen.queryByText(/Review these steps/)).not.toBeInTheDocument()
    fireEvent.click(task)
    expect(await screen.findByText(/Review these steps/)).toBeVisible()
  })

  it('does not dismiss review when there are no current checkable steps', async () => {
    desk.getKeyCommitment.mockResolvedValue({
      ok: true,
      data: tracked({ needsCheckReview: true, subtaskChecks: [], followupChecks: [] }),
    })
    render(<CommitmentCard />)
    expect(await screen.findByText(/Review these steps/)).toBeVisible()
  })

  it('fallback steps are labelled not tracked and render no checkboxes', async () => {
    desk.getKeyCommitment.mockResolvedValue({
      ok: true,
      data: tracked({
        breakdown: {
          subtasks: ['Generic step one', 'Generic step two'],
          followups: [],
          fallback: true,
        },
        subtaskChecks: [],
        followupChecks: [],
        entries: [{ source: 'owner', id: owner().id, text: owner().text }],
      }),
    })
    render(<CommitmentCard />)
    expect(await screen.findByText('General steps, not tracked')).toBeTruthy()
    expect(screen.getByText('Generic step one')).toBeTruthy()
    expect(screen.queryByLabelText('Generic step one')).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'Generic step one' })).toBeNull()
    // No tracked-checks wording anywhere in the fallback state.
    expect(screen.queryByText(/tracked checks/)).toBeNull()
    // The owner item still gets its own checkbox.
    expect(screen.getByLabelText('Book the review room')).toBeTruthy()
  })

  it('owner add, edit, set aside and reopen are direct actions', async () => {
    render(<CommitmentCard />)
    await screen.findByText('Book the review room')

    fireEvent.change(screen.getByLabelText('New commitment'), { target: { value: 'New thing' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add commitment' }))
    expect(desk.addCommitment).toHaveBeenCalledWith({ text: 'New thing' })
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).not.toBeDisabled())

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Edit commitment'), {
      target: { value: 'Edited thing' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(desk.editCommitment).toHaveBeenCalledWith({ id: owner().id, text: 'Edited thing' })

    fireEvent.click(await screen.findByRole('button', { name: 'Set aside' }))
    expect(desk.setCommitmentStatus).toHaveBeenCalledWith({ id: owner().id, status: 'dismissed' })
  })

  it('a set-aside commitment offers Reopen, and refresh re-reads the card', async () => {
    desk.getKeyCommitment.mockResolvedValue({
      ok: true,
      data: tracked({
        ownerCommitments: [],
        setAsideCommitments: [owner({ status: 'dismissed' })],
      }),
    })
    render(<CommitmentCard />)
    expect(await screen.findByRole('button', { name: 'Reopen' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))
    expect(desk.reopenCommitment).toHaveBeenCalledWith({ id: owner().id })
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: 'Refresh prep with AI' })).not.toBeDisabled(),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Refresh prep with AI' }))
    expect(desk.getKeyCommitment).toHaveBeenCalledWith('refresh')
  })

  it('post-action reloads are cache-only, never a generation trigger', async () => {
    render(<CommitmentCard />)
    await screen.findByText('Book the review room')
    desk.getKeyCommitment.mockClear()
    fireEvent.change(screen.getByLabelText('New commitment'), {
      target: { value: 'Another thing' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add commitment' }))
    await vi.waitFor(() => expect(desk.addCommitment).toHaveBeenCalled())
    await vi.waitFor(() => expect(desk.getKeyCommitment).toHaveBeenCalled())
    expect(desk.getKeyCommitment).toHaveBeenCalledWith('cache-only')
    expect(desk.getKeyCommitment).not.toHaveBeenCalledWith('ensure')
    expect(desk.getKeyCommitment).not.toHaveBeenCalledWith('refresh')
  })

  it('shows the owner read failure instead of an empty list', async () => {
    desk.getKeyCommitment.mockResolvedValue({
      ok: true,
      data: tracked({
        ownerCommitments: [],
        setAsideCommitments: [],
        ownerError: 'COMMITMENTS_UNAVAILABLE',
      }),
    })
    render(<CommitmentCard />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText(/could not be read/)).toBeTruthy()
    expect(screen.queryByText('No owner commitments yet.')).toBeNull()
  })

  it('shows an honest empty state when no calendar is connected', async () => {
    desk.getKeyCommitment.mockResolvedValue({
      ok: true,
      data: tracked({
        connected: false,
        meeting: null,
        breakdown: null,
        subtaskChecks: [],
        followupChecks: [],
      }),
    })
    render(<CommitmentCard />)
    expect(await screen.findByText(/Connect a calendar file/)).toBeTruthy()
    expect(screen.getByText('Book the review room')).toBeTruthy()
  })
})
