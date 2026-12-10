import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Brief } from '../../shared/brief'
import type { BriefIpcResult } from '../../shared/ipc-contract'
import { DeskView } from './desk-view'

const base: Brief = {
  generatedAt: 1,
  workbook: { status: 'no-baseline' },
  inbox: { unreadCount: 0, items: [] },
}
const getBrief = vi.fn<() => Promise<BriefIpcResult>>()

beforeEach(() => {
  getBrief.mockReset()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getBrief, setDataSource: vi.fn(), pickDataSource: vi.fn() },
  })
})

it('keeps Retry for an unconfigured brief until the endpoint screen can set a key', async () => {
  getBrief.mockResolvedValue({
    ok: true,
    data: {
      ...base,
      narrative: {
        status: 'error',
        message: 'No AI endpoint is saved; set the base URL in settings.',
        call: null,
        manifest: [],
        retryable: true,
      },
    },
  })
  render(<DeskView />)

  expect(await screen.findByRole('alert')).toHaveTextContent('No AI endpoint is saved')
  expect(screen.queryByRole('button', { name: 'Open settings' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(getBrief).toHaveBeenCalledTimes(2))
})
