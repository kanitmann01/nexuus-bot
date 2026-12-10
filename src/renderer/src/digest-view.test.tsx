import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Commitment, Digest } from '../../shared/digest'
import type { CommitmentIpcResult, DigestIpcResult } from '../../shared/ipc-contract'
import { DigestView } from './digest-view'

const commitment = (n: number, text: string): Commitment => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  text,
  status: 'active',
  createdAt: 1_772_611_200_000,
  updatedAt: 1_772_611_200_000,
})

const digest: Digest = {
  generatedAt: 1_772_611_200_000,
  note: '1 commitment and 1 change in your digest.',
  commitments: [commitment(1, 'Send the invoice · 日本語')],
  changes: [
    {
      key: 'mail:m1',
      source: 'mail',
      title: 'Renewal 👍',
      detail: 'one unread message',
      at: 1_772_611_000_000,
      endsAt: null,
      allDay: false,
    },
  ],
  sources: [
    { id: 'workbook', status: 'quiet', count: 0, note: 'No workbook changes.' },
    { id: 'calendar', status: 'quiet', count: 0, note: 'Nothing on the calendar.' },
    { id: 'mail', status: 'ready', count: 1, note: '1 unread message.' },
  ],
}

const getDigest = vi.fn<() => Promise<DigestIpcResult>>()
const addCommitment = vi.fn<(request: { text: string }) => Promise<CommitmentIpcResult>>()
const completeCommitment = vi.fn<(request: { id: string }) => Promise<CommitmentIpcResult>>()
const dismissCommitment = vi.fn<(request: { id: string }) => Promise<CommitmentIpcResult>>()

beforeEach(() => {
  for (const mock of [getDigest, addCommitment, completeCommitment, dismissCommitment]) {
    mock.mockReset()
  }
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getDigest, addCommitment, completeCommitment, dismissCommitment },
  })
  getDigest.mockResolvedValue({ ok: true, data: digest })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('DigestView', () => {
  it('shows a status while the digest loads', () => {
    getDigest.mockReturnValue(new Promise(() => {}))
    render(<DigestView />)
    expect(screen.getByRole('status')).toHaveTextContent('Reading your digest…')
  })

  it('renders the note, the commitments and the changes unchanged', async () => {
    render(<DigestView />)
    expect(await screen.findByText(digest.note)).toBeInTheDocument()
    expect(screen.getByText('Send the invoice · 日本語')).toBeInTheDocument()
    expect(screen.getByText('Renewal 👍')).toBeInTheDocument()
    expect(screen.getByText('one unread message')).toBeInTheDocument()
  })

  it('shows an empty state instead of an error when nothing is there', async () => {
    getDigest.mockResolvedValue({
      ok: true,
      data: { ...digest, note: 'Nothing in your digest yet.', commitments: [], changes: [] },
    })
    render(<DigestView />)
    expect(await screen.findByText('Nothing in your digest yet.')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Nothing is on you today. It stays empty until a commitment or a change arrives.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows the typed error and retries on request', async () => {
    getDigest
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'COMMITMENTS_UNAVAILABLE', message: 'The commitments could not be read.' },
      })
      .mockResolvedValueOnce({ ok: true, data: digest })
    render(<DigestView />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-error-code', 'COMMITMENTS_UNAVAILABLE')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(digest.note)).toBeInTheDocument()
    expect(getDigest).toHaveBeenCalledTimes(2)
  })

  it('adds a commitment and reloads the digest', async () => {
    addCommitment.mockResolvedValue({ ok: true, data: commitment(2, 'Call Priya') })
    render(<DigestView />)
    await screen.findByText(digest.note)
    fireEvent.change(screen.getByLabelText('Add a commitment'), {
      target: { value: '  Call Priya  ' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => {
      expect(addCommitment).toHaveBeenCalledWith({ text: 'Call Priya' })
    })
    await waitFor(() => {
      expect(getDigest).toHaveBeenCalledTimes(2)
    })
    expect(screen.getByLabelText('Add a commitment')).toHaveValue('')
  })

  it('completes and dismisses by id, each reloading the digest', async () => {
    completeCommitment.mockResolvedValue({
      ok: true,
      data: { ...commitment(1, 'x'), status: 'done' },
    })
    dismissCommitment.mockResolvedValue({
      ok: true,
      data: { ...commitment(1, 'x'), status: 'dismissed' },
    })
    render(<DigestView />)
    await screen.findByText(digest.note)
    fireEvent.click(screen.getByRole('button', { name: 'Complete Send the invoice · 日本語' }))
    await waitFor(() => {
      expect(completeCommitment).toHaveBeenCalledWith({ id: digest.commitments[0]?.id })
    })
    await waitFor(() => {
      expect(getDigest).toHaveBeenCalledTimes(2)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Send the invoice · 日本語' }))
    await waitFor(() => {
      expect(dismissCommitment).toHaveBeenCalledWith({ id: digest.commitments[0]?.id })
    })
    await waitFor(() => {
      expect(getDigest).toHaveBeenCalledTimes(3)
    })
  })

  it('reports a refused mutation and does not reload', async () => {
    addCommitment.mockResolvedValue({
      ok: false,
      error: { code: 'COMMITMENT_LIMIT', message: 'The commitments list is full.' },
    })
    render(<DigestView />)
    await screen.findByText(digest.note)
    fireEvent.change(screen.getByLabelText('Add a commitment'), { target: { value: 'One more' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The commitments list is full.')
    expect(getDigest).toHaveBeenCalledTimes(1)
  })

  it('shows each source state and offers a retry when one is unavailable', async () => {
    getDigest.mockResolvedValue({
      ok: true,
      data: {
        ...digest,
        sources: [
          {
            id: 'workbook',
            status: 'unavailable',
            count: 0,
            note: 'The workbook file was not found.',
          },
          { id: 'calendar', status: 'quiet', count: 0, note: 'Nothing on the calendar.' },
          { id: 'mail', status: 'ready', count: 1, note: '1 unread message.' },
        ],
      },
    })
    render(<DigestView />)
    expect(await screen.findByRole('list', { name: 'Digest sources' })).toBeInTheDocument()
    expect(screen.getByText('The workbook file was not found.')).toBeInTheDocument()
    // Degradation is announced, not carried by colour alone.
    expect(screen.getByText('Unavailable:')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => {
      expect(getDigest).toHaveBeenCalledTimes(2)
    })
  })

  it('asks only to omit the entries it was given', async () => {
    const omitEntries = ['workbook:changed:row-1', 'mail:m-1'] as const
    render(<DigestView omitEntries={omitEntries} />)
    await screen.findByText(digest.note)
    expect(getDigest).toHaveBeenCalledWith({
      omitEntries: ['workbook:changed:row-1', 'mail:m-1'],
    })
  })

  it('counts the cap in code points and never sends a text over it', async () => {
    render(<DigestView />)
    await screen.findByText(digest.note)
    const field = screen.getByLabelText('Add a commitment')
    // 280 emoji are 560 UTF-16 units: a code-unit cap would have refused them.
    fireEvent.change(field, { target: { value: '👍'.repeat(280) } })
    expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled()
    fireEvent.change(field, { target: { value: '👍'.repeat(281) } })
    expect(screen.getByText('At most 280 characters; this is 281.')).toBeInTheDocument()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
    expect(addCommitment).not.toHaveBeenCalled()
  })

  it('does not re-read when a fresh array carries the same entries', async () => {
    const { rerender } = render(<DigestView omitEntries={['mail:1']} />)
    await screen.findByText(digest.note)
    rerender(<DigestView omitEntries={['mail:1']} />)
    expect(getDigest).toHaveBeenCalledTimes(1)
  })

  it('sends an entry longer than the old 200 cap intact', async () => {
    const entry = `workbook:changed:${'x'.repeat(300)}`
    render(<DigestView omitEntries={[entry]} />)
    await screen.findByText(digest.note)
    expect(getDigest).toHaveBeenCalledWith({ omitEntries: [entry] })
  })

  it('keeps a newline in an entry instead of splitting it', async () => {
    const entry = 'workbook:changed:line\nbreak'
    render(<DigestView omitEntries={[entry]} />)
    await screen.findByText(digest.note)
    expect(getDigest).toHaveBeenCalledWith({ omitEntries: [entry] })
  })

  it('never lets an over-long entry make the request invalid', async () => {
    render(<DigestView omitEntries={[`workbook:changed:${'x'.repeat(5000)}`]} />)
    await screen.findByText(digest.note)
    // It is simply not omitted: the digest still reads.
    expect(getDigest).toHaveBeenCalledWith({ omitEntries: [] })
  })

  it('counts after trimming and folding, as the store does', async () => {
    render(<DigestView />)
    await screen.findByText(digest.note)
    const field = screen.getByLabelText('Add a commitment')
    // 280 real characters plus padding: over the raw count, exactly at the cap.
    fireEvent.change(field, { target: { value: `  ${'a'.repeat(280)}   ` } })
    expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled()
    expect(screen.queryByText(/At most 280 characters/)).not.toBeInTheDocument()
    addCommitment.mockResolvedValue({ ok: true, data: commitment(3, 'a'.repeat(280)) })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => {
      expect(addCommitment).toHaveBeenCalledWith({ text: 'a'.repeat(280) })
    })
  })
})
