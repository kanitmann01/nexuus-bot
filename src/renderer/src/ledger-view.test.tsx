import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { IpcResult, LedgerListResult } from '../../shared/ipc-contract'
import { LedgerView } from './ledger-view'

const common = {
  endpoint: 'https://example.test',
  purpose: 'ask',
  outcome: 'complete',
  durationMs: 1,
  requestBytes: 2,
  responseBytes: 3,
}
const entry = (id: string, startedAt = Date.parse('2026-01-01T12:34:56.789Z')) => ({
  ...common,
  id,
  startedAt,
})
const ok = (data: ReturnType<typeof entry>[]): IpcResult<ReturnType<typeof entry>[]> => ({
  ok: true,
  data,
})
const failure: LedgerListResult = {
  ok: false,
  error: { code: 'INTERNAL', message: 'The ledger is unavailable.' },
}

const install = (listLedger: () => Promise<LedgerListResult>) => {
  const desk = { listLedger: vi.fn(listLedger) }
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  return desk
}

describe('LedgerView', () => {
  it('shows an unambiguous timestamp and handles an out-of-range timestamp in list and detail', async () => {
    install(async () => ok([entry('valid'), entry('invalid', 8640000000000001)]))
    const { container } = render(<LedgerView />)
    const list = await screen.findByRole('list', { name: 'Model calls' })
    const rows = list.querySelectorAll('[data-ledger-row]')
    const validTime = rows[0]?.querySelector('time')
    const invalidTime = rows[1]?.querySelector('time')
    expect(validTime).toHaveAttribute('datetime', '2026-01-01T12:34:56.789Z')
    expect(validTime).toHaveAttribute('title', '2026-01-01T12:34:56.789Z')
    expect(validTime).not.toBeEmpty()
    expect(rows[0]?.querySelector('[data-ledger-endpoint]')).toHaveAttribute(
      'title',
      'https://example.test',
    )
    expect(rows[0]?.querySelector('[data-ledger-outcome]')).toHaveTextContent('Complete')
    expect(invalidTime).not.toHaveAttribute('datetime')
    expect(invalidTime).toHaveTextContent('Invalid time')
    fireEvent.click(rows[1]?.querySelector('button') as HTMLElement)
    expect(screen.getByRole('region', { name: 'Ledger detail' })).toHaveTextContent('Invalid time')
    fireEvent.click(rows[0]?.querySelector('button') as HTMLElement)
    expect(
      screen.getByRole('region', { name: 'Ledger detail' }).querySelector('dd time'),
    ).toHaveAttribute('title', '2026-01-01T12:34:56.789Z')
    expect(screen.getByRole('region', { name: 'Ledger detail' })).toHaveTextContent('Complete')
    expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('region', { name: 'Ledger detail' })).not.toBeInTheDocument()
  })

  it('advances the server offset by the rows returned, not the rows kept after dedupe', async () => {
    const first = Array.from({ length: 50 }, (_, index) => entry(`call-${index}`))
    const desk = install(async ({ offset }: { offset?: number } = {}) =>
      offset === 50 ? ok([entry('call-49'), entry('call-50')]) : ok(first),
    )
    const { container } = render(<LedgerView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }))

    await waitFor(() => expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(51))
    expect(desk.listLedger.mock.calls).toEqual([
      [{ offset: 0, limit: 50 }],
      [{ offset: 50, limit: 50 }],
    ])
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument()
  })

  it('refreshes from the first page and replaces what was shown', async () => {
    let call = 0
    const desk = install(async () => {
      call += 1
      return call === 1 ? ok([entry('one')]) : ok([entry('two'), entry('three')])
    })
    const { container } = render(<LedgerView />)

    await waitFor(() => expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    await waitFor(() => expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(2))
    expect(desk.listLedger.mock.calls).toEqual([
      [{ offset: 0, limit: 50 }],
      [{ offset: 0, limit: 50 }],
    ])
  })

  it('keeps the open row selected across a refresh and closes it when the row is gone', async () => {
    let call = 0
    install(async () => {
      call += 1
      if (call === 1) return ok([entry('one'), entry('two')])
      if (call === 2) return ok([entry('one'), entry('two')])
      return ok([entry('two')])
    })
    const { container } = render(<LedgerView />)

    const firstRow = await waitFor(() => {
      const row = container.querySelector('[data-ledger-row] button')
      if (!row) throw new Error('row missing')
      return row
    })
    fireEvent.click(firstRow)
    expect(firstRow).toHaveAttribute('aria-expanded', 'true')
    expect(firstRow).toHaveAttribute('data-selected', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(screen.getByRole('region', { name: 'Ledger detail' })).toBeVisible())
    expect(container.querySelector('[data-ledger-row] button')).toHaveAttribute(
      'aria-expanded',
      'true',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Ledger detail' })).not.toBeInTheDocument(),
    )
  })

  it('refreshes the pages already on screen instead of collapsing to one', async () => {
    const first = Array.from({ length: 50 }, (_, index) => entry(`call-${index}`))
    const desk = install(async ({ offset }: { offset?: number } = {}) =>
      offset === 50 ? ok([entry('call-50')]) : ok(first),
    )
    const { container } = render(<LedgerView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }))
    await waitFor(() => expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(51))
    desk.listLedger.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    await waitFor(() =>
      expect(desk.listLedger.mock.calls).toEqual([
        [{ offset: 0, limit: 50 }],
        [{ offset: 50, limit: 50 }],
      ]),
    )
    expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(51)
  })

  it('closes the detail on Escape and returns focus to its row', async () => {
    install(async () => ok([entry('one')]))
    const { container } = render(<LedgerView />)

    const row = await waitFor(() => {
      const button = container.querySelector('[data-ledger-row] button')
      if (!button) throw new Error('row missing')
      return button
    })
    fireEvent.click(row)
    const detail = screen.getByRole('region', { name: 'Ledger detail' })
    await waitFor(() => expect(detail).toHaveFocus())
    fireEvent.keyDown(detail, { key: 'Escape' })

    expect(screen.queryByRole('region', { name: 'Ledger detail' })).not.toBeInTheDocument()
    expect(row).toHaveFocus()
  })

  it('offers a retry when the first read fails instead of a dead end', async () => {
    let call = 0
    install(async () => {
      call += 1
      return call === 1 ? failure : ok([entry('after-retry')])
    })
    const { container } = render(<LedgerView />)

    expect(await screen.findByRole('alert')).toHaveTextContent('The ledger is unavailable.')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    await waitFor(() => expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(1))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('speaks one agent summary of the calls shown', async () => {
    install(async () => ok([entry('done'), { ...entry('failed'), outcome: 'error' }]))
    render(<LedgerView />)

    expect(
      await screen.findByText(
        'I made the 2 model calls shown here for you: 1 completed, 1 failed.',
      ),
    ).toBeInTheDocument()
  })

  it('does not call a cancelled call still running', async () => {
    install(async () => ok([entry('done'), { ...entry('stopped'), outcome: 'cancelled' }]))
    render(<LedgerView />)

    expect(
      await screen.findByText(
        'I made the 2 model calls shown here for you: 1 completed, 0 failed, 1 ended another way.',
      ),
    ).toBeInTheDocument()
  })
})
