// Review #37: the locked suite pins node identity, not the live-region ARIA attributes.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { BriefIpcResult as R } from '../../shared/ipc-contract'
import { DeskView } from './desk-view'

it('status region: one node with polite+atomic across loading, error, retry, success', async () => {
  let done!: (r: R) => void
  const wb = { status: 'no-baseline' }
  const next = new Promise<R>((r) => { done = r }) // biome-ignore format: compact
  const getBrief = vi.fn().mockRejectedValueOnce(new Error('x')).mockReturnValueOnce(next)
  Object.defineProperty(window, 'desk', { configurable: true, value: { getBrief } })
  render(<DeskView />)
  const node = screen.getByRole('status')
  const pinned = () => {
    expect(screen.getAllByRole('status')).toEqual([node])
    expect(node).toHaveAttribute('aria-live', 'polite')
    expect(node).toHaveAttribute('aria-atomic', 'true')
  }
  pinned()
  await waitFor(() => screen.getByRole('alert'))
  pinned()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  pinned()
  await act(async () =>
    done({
      ok: true,
      data: { generatedAt: 1, workbook: wb, inbox: { unreadCount: 0, items: [] } },
    } as R),
  )
  pinned()
})
