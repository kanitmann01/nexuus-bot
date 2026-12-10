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

it('keeps an unconfigured brief calm: no alert, no empty sources, no dead controls', async () => {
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

  expect(await screen.findByText(/without a connection/i)).toBeInTheDocument()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText('What I used')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  // #182 landed the endpoint screen, but DeskView still has no handler that
  // opens it: an "Open settings" control here would be the same dead end #217
  // removes for Retry. Pin its absence until the deep link is actually wired.
  expect(screen.queryByRole('button', { name: 'Open settings' })).toBeNull()
  // The deterministic brief is not blocked by the missing connection.
  expect(screen.getByRole('region', { name: 'Opening brief' })).toHaveAttribute(
    'data-brief-state',
    'no-baseline',
  )
})
