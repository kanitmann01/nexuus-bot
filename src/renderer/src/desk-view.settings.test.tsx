import { fireEvent, render, screen } from '@testing-library/react'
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

it('deep-links an unconfigured brief to settings instead of a dead Retry', async () => {
  getBrief.mockResolvedValue({
    ok: true,
    data: {
      ...base,
      narrative: {
        status: 'error',
        message: 'No AI endpoint is saved.',
        call: null,
        manifest: [],
        retryable: true,
        action: 'settings',
      },
    },
  })
  const onOpenSettings = vi.fn()
  render(<DeskView onOpenSettings={onOpenSettings} />)

  expect(await screen.findByRole('alert')).toHaveTextContent('No AI endpoint is saved.')
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Open settings' }))
  expect(onOpenSettings).toHaveBeenCalledTimes(1)
})
