import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Brief } from '../../shared/brief'
import type { BriefIpcResult } from '../../shared/ipc-contract'
import { DeskView } from './desk-view'

const base: Brief = {
  generatedAt: 1,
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

describe('DeskView: recovering a failed brief', () => {
  it('offers Settings when wired, and falls back to Retry when it is not', async () => {
    getBrief.mockResolvedValue(
      ok({
        ...base,
        narrative: {
          status: 'error',
          message: 'No AI endpoint is saved.',
          call: null,
          manifest: [],
          retryable: true,
          action: 'settings',
        },
      }),
    )
    const onOpenSettings = vi.fn()
    const first = render(<DeskView onOpenSettings={onOpenSettings} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('No AI endpoint is saved.')
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }))
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
    first.unmount()

    render(<DeskView />)
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open settings' })).toBeNull()
  })

  it('names a capped manifest by count, never a raw identifier', async () => {
    getBrief.mockResolvedValue(
      ok({
        ...base,
        narrative: {
          status: 'ok',
          text: 'Several things arrived.',
          call: { id: 'c', purpose: 'brief' },
          manifest: ['brief:workbook:no-baseline', 'brief:more:3'],
        },
      }),
    )
    render(<DeskView />)
    await screen.findByText('Several things arrived.')
    const details = screen.getByText('What I used').closest('details') as HTMLElement
    expect(details.textContent).toContain('+3 more sources')
    expect(details.textContent).not.toMatch(/brief:/)
  })
})
