import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  WorkbookClearMappingResult,
  WorkbookPickFileResult,
  WorkbookPreviewData,
  WorkbookPreviewResult,
  WorkbookSetMappingRequest,
  WorkbookSetMappingResult,
} from '../../shared/ipc-contract'
import { WorkbookSettings } from './workbook-settings'

const previewData: WorkbookPreviewData = {
  fileName: 'sales.xlsx',
  sheets: ['Pipeline'],
  sheet: 'Pipeline',
  columns: ['Deal', 'Region', 'Stage', 'Amount', 'Close date', 'Win chance'],
  rows: [['Acme', 'EU', 'Open', '12000', '2026-03-03', '45%']],
  mapping: null,
}

const previewWorkbook = vi.fn<() => Promise<WorkbookPreviewResult>>()
const pickWorkbookFile = vi.fn<() => Promise<WorkbookPickFileResult>>()
const setWorkbookMapping =
  vi.fn<(request: WorkbookSetMappingRequest) => Promise<WorkbookSetMappingResult>>()
const clearWorkbookMapping = vi.fn<() => Promise<WorkbookClearMappingResult>>()

beforeEach(() => {
  previewWorkbook.mockReset()
  pickWorkbookFile.mockReset()
  setWorkbookMapping.mockReset()
  clearWorkbookMapping.mockReset()
  previewWorkbook.mockResolvedValue({ ok: true, data: previewData })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { previewWorkbook, pickWorkbookFile, setWorkbookMapping, clearWorkbookMapping },
  })
})

const chooseAllRoles = (): void => {
  fireEvent.change(screen.getByLabelText('Deal column'), { target: { value: 'Deal' } })
  fireEvent.change(screen.getByLabelText('Region column'), { target: { value: 'Region' } })
  fireEvent.change(screen.getByLabelText('Stage column'), { target: { value: 'Stage' } })
  fireEvent.change(screen.getByLabelText('Amount column'), { target: { value: 'Amount' } })
  fireEvent.change(screen.getByLabelText('Close date column'), {
    target: { value: 'Close date' },
  })
}

describe('WorkbookSettings', () => {
  it('shows the chosen file by name with a bounded preview, formatted as the user sees it', async () => {
    render(<WorkbookSettings />)

    expect(await screen.findByText(/sales\.xlsx is chosen but not mapped yet/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Assign column Amount' })).toBeInTheDocument()
    expect(screen.getByText('45%')).toBeInTheDocument()
    expect(screen.getByLabelText('Amount column')).toBeInTheDocument()
  })

  it('assigns a column by clicking its preview header', async () => {
    render(<WorkbookSettings />)
    await screen.findByText(/sales\.xlsx is chosen but not mapped yet/)

    fireEvent.click(screen.getByRole('button', { name: 'Assign column Deal' }))
    expect(screen.getByLabelText('Deal column')).toHaveValue('Deal')
  })

  it('saves the five roles and says the next read starts a fresh baseline', async () => {
    setWorkbookMapping.mockResolvedValue({
      ok: true,
      data: {
        ...previewData,
        mapping: {
          fileName: 'sales.xlsx',
          sheet: 'Pipeline',
          columns: {
            deal: 'Deal',
            region: 'Region',
            stage: 'Stage',
            amount: 'Amount',
            close: 'Close date',
          },
        },
      },
    })
    render(<WorkbookSettings />)
    await screen.findByText(/sales\.xlsx is chosen but not mapped yet/)

    chooseAllRoles()
    fireEvent.click(screen.getByRole('button', { name: 'Save mapping' }))

    expect(
      await screen.findByText('Mapping saved. The next read starts a fresh baseline.'),
    ).toBeInTheDocument()
    expect(setWorkbookMapping).toHaveBeenCalledWith({
      fileName: 'sales.xlsx',
      sheet: 'Pipeline',
      columns: {
        deal: 'Deal',
        region: 'Region',
        stage: 'Stage',
        amount: 'Amount',
        close: 'Close date',
      },
    })
  })

  // Negative control: a plain refusal from main reaches the card with its code.
  it('shows a refused save with its plain reason', async () => {
    setWorkbookMapping.mockResolvedValue({
      ok: false,
      error: {
        code: 'WORKBOOK_INVALID',
        message:
          'The amount column "Amount" has text where a number belongs. Amounts must be plain numbers.',
      },
    })
    render(<WorkbookSettings />)
    await screen.findByText(/sales\.xlsx is chosen but not mapped yet/)

    chooseAllRoles()
    fireEvent.click(screen.getByRole('button', { name: 'Save mapping' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-error-code', 'WORKBOOK_INVALID')
    expect(alert).toHaveTextContent('The amount column "Amount" has text')
  })

  it('offers the file picker and applies the picked preview', async () => {
    pickWorkbookFile.mockResolvedValue({
      ok: true,
      data: { changed: true, preview: previewData },
    })
    previewWorkbook.mockResolvedValue({
      ok: true,
      data: { fileName: null, sheets: [], sheet: null, columns: [], rows: [], mapping: null },
    })
    render(<WorkbookSettings />)
    await screen.findByText('No workbook file is chosen.')

    fireEvent.click(screen.getByRole('button', { name: 'Choose workbook file' }))

    await waitFor(() =>
      expect(screen.getByText(/Workbook file chosen\. Map its columns/)).toBeInTheDocument(),
    )
    expect(pickWorkbookFile).toHaveBeenCalledTimes(1)
  })
})

describe('WorkbookSettings: sheet divergence and legacy mode', () => {
  const sheetPreview = (sheet: string, deal: string): WorkbookPreviewData => ({
    ...previewData,
    sheets: ['Pipeline', 'Archive'],
    sheet,
    rows: [[deal, 'EU', 'Open', '12000', '2026-03-03', '45%']],
    mapping: {
      fileName: 'sales.xlsx',
      sheet: 'Pipeline',
      columns: {
        deal: 'Deal',
        region: 'Region',
        stage: 'Stage',
        amount: 'Amount',
        close: 'Close date',
      },
    },
  })

  it('prefills suggested roles for an unmapped sheet', async () => {
    render(<WorkbookSettings />)
    await screen.findByText(/sales\.xlsx is chosen but not mapped yet/)
    expect(screen.getByLabelText('Deal column')).toHaveValue('Deal')
    expect(screen.getByLabelText('Close date column')).toHaveValue('Close date')
  })

  it('shows the sheet actually read, resets choices on divergence, and saves the second sheet', async () => {
    setWorkbookMapping.mockResolvedValue({
      ok: true,
      data: {
        ...sheetPreview('Archive', 'Zeta'),
        mapping: {
          fileName: 'sales.xlsx',
          sheet: 'Archive',
          columns: {
            deal: 'Deal',
            region: 'Region',
            stage: 'Stage',
            amount: 'Amount',
            close: 'Close date',
          },
        },
      },
    })
    previewWorkbook
      .mockResolvedValueOnce({ ok: true, data: sheetPreview('Pipeline', 'Acme') })
      .mockResolvedValueOnce({ ok: true, data: sheetPreview('Archive', 'Zeta') })
    render(<WorkbookSettings />)
    await screen.findByText(/Mapped to sales\.xlsx/)
    // Saved choices for Pipeline are restored on Pipeline.
    expect(screen.getByLabelText('Deal column')).toHaveValue('Deal')

    fireEvent.change(screen.getByLabelText('Workbook sheet'), { target: { value: 'Archive' } })

    // The preview now shows the Archive sheet it actually read, and the
    // sheet select says Archive (not the saved Pipeline mapping).
    expect(await screen.findByText('Zeta')).toBeInTheDocument()
    expect(screen.getByLabelText('Workbook sheet')).toHaveValue('Archive')
    // Suggestions for the Archive headers are prefilled (identical headers here).
    expect(screen.getByLabelText('Amount column')).toHaveValue('Amount')

    fireEvent.click(screen.getByRole('button', { name: 'Save mapping' }))
    await waitFor(() => expect(setWorkbookMapping).toHaveBeenCalled())
    expect(setWorkbookMapping.mock.calls[0]?.[0]).toMatchObject({ sheet: 'Archive' })
  })

  it('offers the legacy workbook action only when mapped, and applies its preview', async () => {
    clearWorkbookMapping.mockResolvedValue({
      ok: true,
      data: { ...previewData, mapping: null },
    })
    previewWorkbook.mockResolvedValue({ ok: true, data: sheetPreview('Pipeline', 'Acme') })
    render(<WorkbookSettings />)
    await screen.findByText(/Mapped to sales\.xlsx/)

    fireEvent.click(screen.getByRole('button', { name: 'Use the legacy workbook' }))

    expect(
      await screen.findByText(
        'Legacy workbook mode restored. The next read starts a fresh baseline.',
      ),
    ).toBeInTheDocument()
    expect(clearWorkbookMapping).toHaveBeenCalledTimes(1)
  })

  it('refuses the same column for two roles before calling save', async () => {
    render(<WorkbookSettings />)
    await screen.findByText(/sales\.xlsx is chosen but not mapped yet/)

    fireEvent.change(screen.getByLabelText('Region column'), { target: { value: 'Deal' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save mapping' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('used twice')
    expect(setWorkbookMapping).not.toHaveBeenCalled()
  })
})

describe('WorkbookSettings: failed sheet switch', () => {
  it('clears the stale preview and removes Save when the second sheet fails to load', async () => {
    previewWorkbook
      .mockResolvedValueOnce({
        ok: true,
        data: { ...previewData, sheets: ['Pipeline', 'Archive'], sheet: 'Pipeline' },
      })
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'WORKBOOK_INVALID', message: 'The workbook could not be read.' },
      })
    render(<WorkbookSettings />)
    await screen.findByText(/sales\.xlsx is chosen but not mapped yet/)
    expect(screen.getByRole('button', { name: 'Save mapping' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Workbook sheet'), { target: { value: 'Archive' } })

    expect(await screen.findByRole('alert')).toHaveTextContent('The workbook could not be read.')
    expect(screen.queryByRole('button', { name: 'Save mapping' })).not.toBeInTheDocument()
    expect(screen.queryByText('Acme')).not.toBeInTheDocument()
  })
})

describe('WorkbookSettings: wide sheets and source changes', () => {
  it('restores a non-suggested CSV role and offers every valid header beyond the preview', async () => {
    const handled = vi.fn()
    const mapping = {
      fileName: 'sales.csv',
      sheet: null,
      columns: {
        deal: 'Deal',
        region: 'Region',
        stage: 'Stage',
        amount: 'Net revenue',
        close: 'Close date',
      },
    }
    previewWorkbook.mockResolvedValue({
      ok: true,
      data: {
        ...previewData,
        fileName: mapping.fileName,
        sheet: null,
        mappingColumns: [...previewData.columns, 'Net revenue', 'Forecast'],
        sheets: [],
        mapping,
      },
    })
    setWorkbookMapping.mockResolvedValue({ ok: true, data: previewData })
    const poll = vi.fn().mockRejectedValue(new Error('busy'))
    Object.assign(window.desk, { readSourceNow: poll })
    render(<WorkbookSettings focusTarget="workbook" onFocusTargetHandled={handled} />)
    const picker = await screen.findByRole('button', { name: 'Choose a different file' })
    // The preview mounts the picker before its focus effect runs.
    await waitFor(() => expect(picker).toHaveFocus())
    expect(handled).toHaveBeenCalledOnce()
    expect(screen.getByLabelText('Amount column')).toHaveValue('Net revenue')
    fireEvent.change(screen.getByLabelText('Amount column'), { target: { value: 'Forecast' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save mapping' }))
    await waitFor(() => expect(poll).toHaveBeenCalledWith({ source: 'workbook' }))
    expect(setWorkbookMapping).toHaveBeenCalledWith({
      ...mapping,
      columns: { ...mapping.columns, amount: 'Forecast' },
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('cannot save the previous roles under a new sheet while its preview is pending', async () => {
    let finish: (result: WorkbookPreviewResult) => void = () => {}
    const next = new Promise<WorkbookPreviewResult>((resolve) => {
      finish = resolve
    })
    previewWorkbook
      .mockResolvedValueOnce({
        ok: true,
        data: { ...previewData, sheets: ['Pipeline', 'Archive'] },
      })
      .mockReturnValueOnce(next)
    render(<WorkbookSettings />)
    fireEvent.change(await screen.findByLabelText('Workbook sheet'), {
      target: { value: 'Archive' },
    })
    const save = screen.getByRole('button', { name: 'Save mapping' })
    expect(save).toBeDisabled()
    fireEvent.click(save)
    expect(setWorkbookMapping).not.toHaveBeenCalled()
    finish({ ok: true, data: { ...previewData, sheet: 'Archive', rows: [['Zeta']] } })
    await screen.findByText('Zeta')
    expect(save).toBeEnabled()
  })

  it('clears an old load error once a new workbook is picked', async () => {
    previewWorkbook.mockResolvedValueOnce({
      ok: false,
      error: { code: 'WORKBOOK_INVALID', message: 'Broken workbook' },
    })
    pickWorkbookFile.mockResolvedValue({ ok: true, data: { changed: true, preview: previewData } })
    render(<WorkbookSettings />)
    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button', { name: 'Choose workbook file' }))
    await screen.findByText('Acme')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('WorkbookSettings: repairing a saved mapping', () => {
  const mapped = {
    ...previewData,
    mapping: {
      fileName: 'sales.xlsx',
      sheet: 'Pipeline',
      columns: {
        deal: 'Deal',
        region: 'Region',
        stage: 'Stage',
        amount: 'Amount',
        close: 'Close date',
      },
    },
  }
  it('clears a vanished saved column so the replacement header fills the right role', async () => {
    previewWorkbook.mockResolvedValue({
      ok: true,
      data: {
        ...mapped,
        columns: ['Deal', 'Region', 'Stage', 'New amount', 'Close date'],
      },
    })
    render(<WorkbookSettings />)
    const amount = await screen.findByLabelText('Amount column')
    expect(amount).toHaveValue('')
    fireEvent.click(screen.getByRole('button', { name: 'Save mapping' }))
    expect(setWorkbookMapping).not.toHaveBeenCalled()
    expect(await screen.findByRole('alert')).toHaveTextContent(/choose.+amount/i)
    fireEvent.click(screen.getByRole('button', { name: 'Assign column New amount' }))
    expect(amount).toHaveValue('New amount')
    expect(screen.getByLabelText('Region column')).toHaveValue('Region')
  })

  it('names a missing saved sheet and asks for confirmation before using its replacement', async () => {
    previewWorkbook.mockResolvedValue({
      ok: true,
      data: {
        ...mapped,
        sheets: ['Replacement'],
        sheet: 'Replacement',
      },
    })
    render(<WorkbookSettings />)
    expect(await screen.findByText(/Pipeline.+no longer.+Replacement.+save/i)).toBeVisible()
    expect(screen.queryByText(/Mapped to sales.xlsx/)).not.toBeInTheDocument()
    expect(setWorkbookMapping).not.toHaveBeenCalled()
  })

  it('keeps deliberate choices while filtering a sheet with over 200 columns', async () => {
    const headers = [
      ...mapped.columns,
      ...Array.from({ length: 205 }, (_, n) => String(n)),
      'Projected revenue',
    ]
    previewWorkbook.mockResolvedValue({ ok: true, data: { ...mapped, mappingColumns: headers } })
    render(<WorkbookSettings />)
    const search = await screen.findByRole('searchbox', { name: /Filter column names/ })
    const amount = screen.getByLabelText('Amount column')
    expect(amount.querySelectorAll('option')).toHaveLength(201)
    fireEvent.change(search, { target: { value: 'ReVenUE' } })
    expect(amount).toHaveValue('Amount')
    fireEvent.change(amount, { target: { value: 'Projected revenue' } })
    fireEvent.change(search, { target: { value: 'not found' } })
    expect(amount).toHaveValue('Projected revenue')
    expect(screen.getByLabelText('Deal column')).toHaveValue('Deal')
    fireEvent.change(search, { target: { value: '' } })
    expect(amount).toHaveValue('Projected revenue')
  })

  it('does not claim a fresh baseline for an unchanged mapping', async () => {
    previewWorkbook.mockResolvedValue({ ok: true, data: mapped })
    setWorkbookMapping.mockResolvedValue({ ok: true, data: mapped })
    render(<WorkbookSettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Save mapping' }))
    expect(await screen.findByText(/baseline is unchanged/)).toBeVisible()
  })
})
