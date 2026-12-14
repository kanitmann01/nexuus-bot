import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  WorkbookPickFileResult,
  WorkbookPreviewData,
  WorkbookPreviewResult,
  WorkbookSetMappingResult,
} from '../../shared/ipc-contract'
import { WorkbookSettings } from './workbook-settings'

const previewData: WorkbookPreviewData = {
  fileName: 'sales.xlsx',
  sheets: ['Pipeline'],
  columns: ['Deal', 'Region', 'Stage', 'Amount', 'Close date', 'Win chance'],
  rows: [['Acme', 'EU', 'Open', '12000', '2026-03-03', '45%']],
  mapping: null,
}

const previewWorkbook = vi.fn<() => Promise<WorkbookPreviewResult>>()
const pickWorkbookFile = vi.fn<() => Promise<WorkbookPickFileResult>>()
const setWorkbookMapping = vi.fn<() => Promise<WorkbookSetMappingResult>>()

beforeEach(() => {
  previewWorkbook.mockReset()
  pickWorkbookFile.mockReset()
  setWorkbookMapping.mockReset()
  previewWorkbook.mockResolvedValue({ ok: true, data: previewData })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { previewWorkbook, pickWorkbookFile, setWorkbookMapping },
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
          'The amount column "Amount" has text where a number belongs. Amounts must be numbers.',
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
      data: { fileName: null, sheets: [], columns: [], rows: [], mapping: null },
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
