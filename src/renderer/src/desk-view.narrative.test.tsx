import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Brief } from '../../shared/brief'
import type { BriefIpcResult } from '../../shared/ipc-contract'
import { DeskView } from './desk-view'

const base: Brief = {
  generatedAt: 1_772_611_200_000,
  workbook: { status: 'no-baseline' },
  inbox: { unreadCount: 0, items: [] },
}
const getBrief = vi.fn<() => Promise<BriefIpcResult>>()
const ok = (brief: Brief): BriefIpcResult => ({ ok: true, data: brief })

beforeEach(() => {
  getBrief.mockReset()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getBrief, setDataSource: vi.fn(), pickDataSource: vi.fn() },
  })
})

describe('DeskView: the agent-authored narrative', () => {
  it('shows the narrative and what it used as identifiers, never as prompt text', async () => {
    getBrief.mockResolvedValue(
      ok({
        ...base,
        narrative: {
          status: 'ok',
          text: 'The overdue invoice matters most.',
          call: { id: 'call-1', purpose: 'brief' },
          manifest: ['brief:workbook:no-baseline', 'brief:inbox:item:u1'],
        },
      }),
    )
    const { container } = render(<DeskView />)

    expect(await screen.findByText('The overdue invoice matters most.')).toBeInTheDocument()
    expect(container.querySelector('[data-narrative-state="ok"]')).toBeInTheDocument()
    expect(screen.getByText('What I used')).toBeInTheDocument()
    expect(screen.getByText('brief:inbox:item:u1')).toBeInTheDocument()
    expect(screen.getByText(/Prompt and answer text are not stored/)).toBeInTheDocument()
  })

  it('explains a failed narrative and offers a retry that reloads the brief', async () => {
    getBrief
      .mockResolvedValueOnce(
        ok({
          ...base,
          narrative: {
            status: 'error',
            message: 'The AI provider is rate limiting requests.',
            call: { id: 'call-2', purpose: 'brief' },
            manifest: ['brief:workbook:no-baseline'],
            retryable: true,
          },
        }),
      )
      .mockResolvedValue(ok(base))
    render(<DeskView />)

    expect(await screen.findByRole('alert')).toHaveTextContent('rate limiting')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(getBrief).toHaveBeenCalledTimes(2))
  })

  it('keeps the #36 view unchanged when no narrative is present', async () => {
    getBrief.mockResolvedValue(ok(base))
    const { container } = render(<DeskView />)

    await screen.findByRole('heading', { name: 'Opening brief' })
    expect(container.querySelector('[data-narrative-state]')).toBeNull()
    expect(screen.queryByText('What I used')).toBeNull()
  })
})
