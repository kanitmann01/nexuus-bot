import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { IpcResult, LedgerDetailResult, LedgerListResult } from '../../shared/ipc-contract'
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
const detailOk = (
  id: string,
  overrides: Partial<{
    requestText: string | null
    responseText: string | null
    requestTruncated: boolean
    responseTruncated: boolean
  }> = {},
): LedgerDetailResult => ({
  ok: true,
  data: {
    id,
    requestText: 'what I sent',
    responseText: 'what came back',
    requestTruncated: false,
    responseTruncated: false,
    ...overrides,
  },
})

const install = (
  listLedger: (page?: { offset?: number; limit?: number }) => Promise<LedgerListResult>,
  getLedgerDetail: (request: { id: string }) => Promise<LedgerDetailResult> = async ({ id }) =>
    detailOk(id),
  clearLedger: () => Promise<IpcResult<{ cleared: number }>> = async () => ({
    ok: true,
    data: { cleared: 1 },
  }),
) => {
  const desk = {
    listLedger: vi.fn(listLedger),
    getLedgerDetail: vi.fn(getLedgerDetail),
    clearLedger: vi.fn(clearLedger),
  }
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  return desk
}

const openRow = async (container: HTMLElement): Promise<HTMLElement> => {
  const row = await waitFor(() => {
    const button = container.querySelector('[data-ledger-row] button')
    if (!button) throw new Error('row missing')
    return button as HTMLElement
  })
  fireEvent.click(row)
  await screen.findByRole('region', { name: 'Ledger detail' })
  return row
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

  // pins: the open row shows both stored texts, each with its own copy action
  it('shows what I sent and what came back with a copy action each', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    install(async () => ok([entry('one')]))
    const { container } = render(<LedgerView />)

    await openRow(container)

    expect(screen.getByText('what I sent')).toBeInTheDocument()
    expect(screen.getByText('what came back')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Copy what I sent' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('what I sent'))
    fireEvent.click(screen.getByRole('button', { name: 'Copy what came back' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('what came back'))
  })

  // pins: a field cut at the cap says so instead of looking complete
  it('says when a stored text was cut at the cap', async () => {
    install(
      async () => ok([entry('one')]),
      async ({ id }) => detailOk(id, { requestTruncated: true }),
    )
    const { container } = render(<LedgerView />)

    await openRow(container)

    expect(screen.getByText(/I keep the first 256 KiB/)).toBeInTheDocument()
  })

  // pins: a row from before the migration says so instead of showing an empty box
  it('says a row was recorded before the ledger kept text', async () => {
    install(
      async () => ok([entry('old')]),
      async ({ id }) => detailOk(id, { requestText: null, responseText: null }),
    )
    const { container } = render(<LedgerView />)

    await openRow(container)

    expect(screen.getAllByText('This call was recorded before the ledger kept text.')).toHaveLength(
      2,
    )
    expect(screen.queryByRole('button', { name: /^Copy/ })).not.toBeInTheDocument()
  })

  // pins: clearing takes two clicks, then the list and summary are reloaded empty
  it('clears the history only on the second click and refreshes the list', async () => {
    let calls = 0
    const desk = install(async () => {
      calls += 1
      return calls === 1 ? ok([entry('one')]) : ok([])
    })
    const { container } = render(<LedgerView />)
    await waitFor(() => expect(container.querySelectorAll('[data-ledger-row]')).toHaveLength(1))

    fireEvent.click(screen.getByRole('button', { name: 'Clear history' }))
    expect(desk.clearLedger).not.toHaveBeenCalled()
    // The confirm copy says what a second click does, including what it leaves alone.
    expect(
      screen.getByText(/This clears every finished call. A call still running stays/),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Clear finished calls' }))
    await waitFor(() => expect(desk.clearLedger).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(screen.getByText('No model calls have been recorded.')).toBeInTheDocument(),
    )
    expect(desk.listLedger).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(/I made the/)).not.toBeInTheDocument()
  })

  // pins: an armed clear disarms on blur or Escape instead of staying live
  it('disarms clear on blur and Escape', async () => {
    install(async () => ok([entry('one')]))
    render(<LedgerView />)
    const clear = await screen.findByRole('button', { name: 'Clear history' })

    fireEvent.click(clear)
    expect(screen.getByRole('button', { name: 'Clear finished calls' })).toBeInTheDocument()
    fireEvent.blur(clear)
    expect(screen.getByRole('button', { name: 'Clear history' })).toBeInTheDocument()

    fireEvent.click(clear)
    fireEvent.keyDown(clear, { key: 'Escape' })
    expect(screen.getByRole('button', { name: 'Clear history' })).toBeInTheDocument()
  })

  // pins: a refused clipboard write says so instead of claiming it copied
  it('says when a copy fails instead of claiming it worked', async () => {
    const writeText = vi.fn(async () => {
      throw new Error('denied')
    })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    install(async () => ok([entry('one')]))
    const { container } = render(<LedgerView />)

    await openRow(container)
    fireEvent.click(screen.getByRole('button', { name: 'Copy what I sent' }))

    expect(await screen.findByText(/I could not copy it to the clipboard/)).toBeInTheDocument()
    expect(screen.queryByText('Copied')).not.toBeInTheDocument()
  })

  // pins: the legacy fallback rejects when the copy command reports failure
  it('says when the fallback copy command is refused', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    const execCommand = vi.fn(() => false)
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand })
    install(async () => ok([entry('one')]))
    const { container } = render(<LedgerView />)

    await openRow(container)
    fireEvent.click(screen.getByRole('button', { name: 'Copy what came back' }))

    expect(await screen.findByText(/I could not copy it to the clipboard/)).toBeInTheDocument()
    expect(execCommand).toHaveBeenCalledWith('copy')
  })
})
