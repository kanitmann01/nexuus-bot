import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type {
  ActivityEntry,
  ActivityListData,
  ActivityListResult,
  IpcResult,
  LedgerDetailResult,
} from '../../shared/ipc-contract'
import { ActivityView } from './ledger-view'

const TS = Date.parse('2026-01-01T12:34:56.789Z')
const modelEntry = (id: string, ts = TS): ActivityEntry => ({
  id: `model:${id}`,
  ts,
  kind: 'Model call',
  action: 'call',
  target: 'https://example.test',
  status: 'complete',
  detailCode: null,
  routine: false,
  modelCallId: id,
  modelOrPurpose: 'ask',
  durationMs: 1,
  requestBytes: 2,
  responseBytes: 3,
})
const fileEntry = (target = 'plan.csv', ts = TS): ActivityEntry => ({
  id: `event:file-${target}`,
  ts,
  kind: 'File',
  action: 'read',
  target,
  status: 'ok',
  detailCode: 'added=1,removed=0,changed=0',
  routine: false,
  modelCallId: null,
  modelOrPurpose: null,
  durationMs: null,
  requestBytes: null,
  responseBytes: null,
})
const page = (
  rows: ActivityEntry[],
  overrides: Partial<ActivityListData> = {},
): ActivityListResult => ({
  ok: true,
  data: {
    rows,
    total: rows.length,
    routineHidden: 0,
    counts: [...new Set(rows.map((row) => row.kind))].map((kind) => ({
      kind,
      count: rows.filter((row) => row.kind === kind).length,
    })),
    ...overrides,
  },
})
const failure: ActivityListResult = {
  ok: false,
  error: { code: 'INTERNAL', message: 'The activity trail is unavailable.' },
}
const detailOk = (id: string): LedgerDetailResult => ({
  ok: true,
  data: {
    id,
    requestText: 'what I sent',
    responseText: 'what came back',
    requestTruncated: false,
    responseTruncated: false,
  },
})

const install = (
  listActivity: (request?: unknown) => Promise<ActivityListResult>,
  getLedgerDetail: (request: { id: string }) => Promise<LedgerDetailResult> = async ({ id }) =>
    detailOk(id),
  clearLedger: () => Promise<IpcResult<{ cleared: number }>> = async () => ({
    ok: true,
    data: { cleared: 1 },
  }),
  exportActivity: (request?: unknown) => Promise<unknown> = async () => ({
    ok: true,
    data: { saved: true, count: 1 },
  }),
) => {
  const desk = {
    listActivity: vi.fn(listActivity),
    getLedgerDetail: vi.fn(getLedgerDetail),
    clearLedger: vi.fn(clearLedger),
    exportActivity: vi.fn(exportActivity),
  }
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  return desk
}

const openModelRow = async (container: HTMLElement): Promise<HTMLElement> => {
  const row = await waitFor(() => {
    const button = container.querySelector('[data-ledger-row] button')
    if (!button) throw new Error('row missing')
    return button as HTMLElement
  })
  fireEvent.click(row)
  await screen.findByRole('region', { name: 'Model call detail' })
  return row
}

describe('ActivityView', () => {
  it('keeps the PDF preset on failed refresh and CSV, then restores generic Activity', async () => {
    const desk = install(async () => page([]))
    render(<ActivityView initialPreset="presentation-pdf-exports" />)
    expect(await screen.findByText('No PDF export activity yet.')).toBeVisible()
    const preset = 'presentation-pdf-exports'
    expect(desk.listActivity).toHaveBeenLastCalledWith(expect.objectContaining({ preset }))
    desk.listActivity.mockResolvedValueOnce(failure)
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByRole('alert')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(desk.listActivity).toHaveBeenLastCalledWith(expect.objectContaining({ preset }))
    const exportCsv = screen.getByRole('button', { name: 'Export CSV' })
    await waitFor(() => expect(exportCsv).toBeEnabled())
    fireEvent.click(exportCsv)
    expect(desk.exportActivity).toHaveBeenLastCalledWith({ showRoutine: false, preset })
    const clear = screen.getByRole('button', { name: 'Clear PDF export filter' })
    await waitFor(() => expect(clear).toBeEnabled())
    fireEvent.click(clear)
    expect(await screen.findByText('No activity has been recorded yet.')).toBeVisible()
    expect(desk.listActivity.mock.calls.at(-1)?.[0]).not.toHaveProperty('preset')
  })
  it('says plainly when nothing has been recorded yet', async () => {
    install(async () => page([]))
    render(<ActivityView />)
    expect(await screen.findByText('No activity has been recorded yet.')).toBeVisible()
  })

  // pins: one screen lists mixed kinds newest first, non-model rows as plain facts
  it('lists decisions, files and model calls together', async () => {
    install(async () => page([modelEntry('c1'), fileEntry()]))
    const { container } = render(<ActivityView />)
    await screen.findByRole('list', { name: 'Activity trail' })
    expect(container.querySelectorAll('[data-activity-row]')).toHaveLength(2)
    expect(screen.getByText('plan.csv')).toBeVisible()
    expect(screen.getByText('added=1,removed=0,changed=0')).toBeVisible()
  })

  // pins: a model call row opens the existing detail with its stored text and fetch by call id
  it('opens the model call detail for a Model call row', async () => {
    const desk = install(async () => page([modelEntry('call-9')]))
    const { container } = render(<ActivityView />)
    await openModelRow(container)
    expect(desk.getLedgerDetail).toHaveBeenCalledWith({ id: 'call-9' })
    expect(screen.getByText('what I sent')).toBeVisible()
    expect(screen.getByText('what came back')).toBeVisible()
  })

  // pins: a pruned call says its detail is gone instead of showing nothing
  it('says a pruned call detail is gone', async () => {
    install(
      async () => page([modelEntry('gone')]),
      async () => ({
        ok: false,
        error: { code: 'LEDGER_NOT_FOUND', message: 'That model call is no longer recorded.' },
      }),
    )
    const { container } = render(<ActivityView />)
    await openModelRow(container)
    expect(screen.getByText('This call is no longer recorded; its detail is gone.')).toBeVisible()
  })

  // pins: a masked decision row renders its safe target (proposal id), nothing else
  it('renders a decision row by its masked target only', async () => {
    const decision: ActivityEntry = {
      id: 'decision:fb1',
      ts: TS,
      kind: 'Decision',
      action: 'commitment.add',
      target: 'prop-123',
      status: 'dismissed',
      detailCode: null,
      routine: false,
      modelCallId: null,
      modelOrPurpose: null,
      durationMs: null,
      requestBytes: null,
      responseBytes: null,
    }
    install(async () => page([decision]))
    render(<ActivityView />)
    expect(await screen.findByText('prop-123')).toBeVisible()
    expect(screen.getByText('commitment.add')).toBeVisible()
  })

  // pins: kind chips filter on the server
  it('filters by kind chip through the server', async () => {
    const desk = install(async () => page([fileEntry()]))
    render(<ActivityView />)
    await screen.findByText('plan.csv')
    desk.listActivity.mockClear()
    fireEvent.click(screen.getByRole('button', { name: /File \(\d+\)/ }))
    await waitFor(() => expect(desk.listActivity).toHaveBeenCalled())
    expect(desk.listActivity.mock.calls.at(-1)?.[0]).toMatchObject({ kind: 'File' })
  })

  // pins: search goes to the server with the trimmed text
  it('searches through the server on submit', async () => {
    const desk = install(async () => page([]))
    render(<ActivityView />)
    await screen.findByText('No activity has been recorded yet.')
    desk.listActivity.mockClear()
    fireEvent.change(screen.getByLabelText('Search activity'), { target: { value: ' plan ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() => expect(desk.listActivity).toHaveBeenCalled())
    expect(desk.listActivity.mock.calls.at(-1)?.[0]).toMatchObject({ search: 'plan' })
    expect(await screen.findByText('No activity matches these filters.')).toBeVisible()
  })

  it('does not export the previous search while the owner is editing a narrower one', async () => {
    const desk = install(async () => page([fileEntry()]))
    render(<ActivityView />)
    await screen.findByText('plan.csv')
    const exportButton = screen.getByRole('button', { name: 'Export CSV' })
    const search = screen.getByLabelText('Search activity')
    expect(search).toHaveAttribute('maxlength', '200')
    fireEvent.change(search, { target: { value: ' plan ' } })
    expect(exportButton).toBeDisabled()
    fireEvent.click(exportButton)
    expect(desk.exportActivity).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() => expect(exportButton).toBeEnabled())
    fireEvent.click(exportButton)
    await waitFor(() =>
      expect(desk.exportActivity).toHaveBeenCalledWith({ search: 'plan', showRoutine: false }),
    )
    fireEvent.change(search, { target: { value: '' } })
    expect(exportButton).toBeDisabled()
    expect(screen.queryByText(/^Saved 1 row/)).toBeNull()
  })

  it('removes old rows on a failed filter change and requires a successful read to export', async () => {
    const desk = install(async () => page([fileEntry()]))
    render(<ActivityView />)
    await screen.findByText('plan.csv')
    desk.listActivity.mockResolvedValueOnce(failure)
    fireEvent.click(screen.getByRole('button', { name: /Settings \(/ }))
    expect(await screen.findByRole('alert')).toBeVisible()
    expect(screen.queryByText('plan.csv')).toBeNull()
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled()
    desk.listActivity.mockResolvedValueOnce(page([]))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText('No activity matches these filters.')).toBeVisible()
  })

  // pins: routine rows stay hidden by default with an honest count, and the toggle reveals them
  it('hides routine work by default and reveals it on request', async () => {
    const desk = install(async () => page([], { routineHidden: 3 }))
    render(<ActivityView />)
    expect(await screen.findByText('3 routine rows hidden')).toBeVisible()
    expect(screen.queryByText('No activity has been recorded yet.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show routine work' }))
    await waitFor(() => expect(desk.listActivity).toHaveBeenCalled())
    expect(desk.listActivity.mock.calls.at(-1)?.[0]).toMatchObject({ showRoutine: true })
  })

  // pins: export asks main to save and reports the outcome, never a fake save
  it('exports through main and reports the saved count', async () => {
    const desk = install(async () => page([fileEntry()]))
    render(<ActivityView />)
    await screen.findByText('plan.csv')
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }))
    expect(await screen.findByText(/Saved 1 row to the file you chose\./)).toBeVisible()
    expect(screen.getAllByText(/newest 10,000 rows across all sources/).length).toBeGreaterThan(0)
    expect(desk.exportActivity).toHaveBeenCalledTimes(1)
  })

  // pins: a failed first read offers Refresh as the retry
  it('offers a retry when the first read fails', async () => {
    const desk = install(async () => failure)
    render(<ActivityView />)
    expect(await screen.findByRole('alert')).toBeVisible()
    desk.listActivity.mockImplementation(async () => page([]))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText('No activity has been recorded yet.')).toBeVisible()
  })

  // pins: Escape inside the detail closes it and returns focus to the row
  it('closes the detail on Escape and returns focus to its row', async () => {
    install(async () => page([modelEntry('c1')]))
    const { container } = render(<ActivityView />)
    const row = await openModelRow(container)
    const detail = screen.getByRole('region', { name: 'Model call detail' })
    fireEvent.keyDown(detail, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Model call detail' })).not.toBeInTheDocument(),
    )
    expect(document.activeElement).toBe(row)
  })

  // pins: clear history still arms before it clears finished calls
  it('clears finished calls only after arming', async () => {
    const desk = install(async () => page([modelEntry('c1')]))
    render(<ActivityView />)
    await screen.findByText('https://example.test')
    fireEvent.click(screen.getByRole('button', { name: 'Clear history' }))
    expect(desk.clearLedger).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Clear finished calls' }))
    await waitFor(() => expect(desk.clearLedger).toHaveBeenCalledTimes(1))
  })
})
