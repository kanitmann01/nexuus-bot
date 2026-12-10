import { render, screen } from '@testing-library/react'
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

it('shows a calm connection state, not an alert, for an unconfigured brief', async () => {
  getBrief.mockResolvedValue({
    ok: true,
    data: {
      ...base,
      narrative: {
        status: 'error',
        message: 'No AI endpoint is saved; set the base URL in settings.',
        call: null,
        manifest: [],
        retryable: false,
      },
    },
  })
  render(<DeskView />)

  expect(
    await screen.findByText('The brief is ready. The written summary needs your AI connection.'),
  ).toBeInTheDocument()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Open settings' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
})
