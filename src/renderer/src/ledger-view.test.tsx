import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { LedgerView } from './ledger-view'

describe('LedgerView timestamps', () => {
  it('shows an unambiguous timestamp and handles an out-of-range timestamp in list and detail', async () => {
    const common = {
      endpoint: 'https://example.test',
      purpose: 'ask',
      outcome: 'complete',
      durationMs: 1,
      requestBytes: 2,
      responseBytes: 3,
    }
    Object.defineProperty(window, 'desk', {
      configurable: true,
      value: {
        listLedger: vi.fn(async () => ({
          ok: true,
          data: [
            { ...common, id: 'valid', startedAt: Date.parse('2026-01-01T12:34:56.789Z') },
            { ...common, id: 'invalid', startedAt: 8640000000000001 },
          ],
        })),
      },
    })
    const { container } = render(<LedgerView />)
    const list = await screen.findByRole('list', { name: 'Model calls' })
    const rows = within(list).getAllByRole('listitem')
    const validTime = rows[0]?.querySelector('time')
    const invalidTime = rows[1]?.querySelector('time')
    expect(validTime).toHaveAttribute('datetime', '2026-01-01T12:34:56.789Z')
    expect(validTime).toHaveTextContent('2026-01-01T12:34:56.789Z')
    expect(invalidTime).not.toHaveAttribute('datetime')
    expect(invalidTime).toHaveTextContent('Invalid time')
    fireEvent.click(within(rows[1] as HTMLElement).getByRole('button'))
    expect(screen.getByRole('region', { name: 'Ledger detail' })).toHaveTextContent('Invalid time')
    fireEvent.click(within(rows[0] as HTMLElement).getByRole('button'))
    expect(screen.getByRole('region', { name: 'Ledger detail' })).toHaveTextContent(
      '2026-01-01T12:34:56.789Z',
    )
    expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(2)
  })
})
