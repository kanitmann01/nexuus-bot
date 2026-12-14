import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SourcesFreshnessResult } from '../../shared/ipc-contract'
import { SourceFreshnessPanel } from './freshness-panel'

const at = (iso: string): number => new Date(iso).getTime()

const data: SourcesFreshnessResult = {
  ok: true,
  data: {
    sources: [
      {
        id: 'workbook',
        state: 'fresh',
        lastReadAt: at('2026-03-04T09:00:00.000Z'),
        sourceAt: at('2026-03-04T08:30:00.000Z'),
        fileName: 'workbook.csv',
        note: '',
      },
      {
        id: 'calendar',
        state: 'stale',
        lastReadAt: at('2026-03-04T08:00:00.000Z'),
        sourceAt: at('2026-03-03T20:00:00.000Z'),
        fileName: 'flow.json',
        note: 'Calendar data is older than 6 hours.',
      },
      {
        id: 'mail',
        state: 'not-configured',
        lastReadAt: null,
        sourceAt: null,
        fileName: null,
        note: 'No mail folder is set.',
      },
    ],
  },
}

const getSourceFreshness = vi.fn<() => Promise<SourcesFreshnessResult>>()
const readSourceNow = vi.fn()
let changedListener: (() => void) | null = null

beforeEach(() => {
  getSourceFreshness.mockReset()
  readSourceNow.mockReset()
  getSourceFreshness.mockResolvedValue(data)
  readSourceNow.mockResolvedValue(data)
  changedListener = null
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      getSourceFreshness,
      readSourceNow,
      onSourcesChanged: (listener: () => void) => {
        changedListener = listener
        return () => {}
      },
    },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SourceFreshnessPanel', () => {
  it('shows one row per source with the state in words and read times', async () => {
    const { container } = render(<SourceFreshnessPanel />)
    await screen.findAllByRole('button', { name: 'Read now' })
    const rows = [...container.querySelectorAll<HTMLElement>('[data-source-row]')]
    expect(rows.map((entry) => entry.dataset.sourceRow)).toEqual(['workbook', 'calendar', 'mail'])
    expect(rows[0]).toHaveAttribute('data-source-state', 'fresh')
    expect(rows[0]?.textContent).toContain('Workbook')
    expect(rows[0]?.textContent).toContain('Last read')
    expect(rows[1]?.textContent).toContain('Stale')
    expect(rows[1]?.textContent).toContain('older than 6 hours')
    expect(rows[2]?.textContent).toContain('Not set up')
    expect(rows[2]?.textContent).toContain('Never read')
    expect(screen.getAllByRole('button', { name: 'Read now' })).toHaveLength(3)
  })

  it('Read now asks main to poll exactly that source', async () => {
    render(<SourceFreshnessPanel />)
    const buttons = await screen.findAllByRole('button', { name: 'Read now' })
    fireEvent.click(buttons[1] as HTMLElement)
    await waitFor(() => expect(readSourceNow).toHaveBeenCalledWith({ source: 'calendar' }))
  })

  it('re-reads when main signals a sources change', async () => {
    render(<SourceFreshnessPanel />)
    await screen.findAllByRole('button', { name: 'Read now' })
    const before = getSourceFreshness.mock.calls.length
    changedListener?.()
    await waitFor(() => expect(getSourceFreshness.mock.calls.length).toBeGreaterThan(before))
  })

  it('renders nothing when the bridge has no freshness surface', () => {
    Object.defineProperty(window, 'desk', { configurable: true, value: {} })
    const { container } = render(<SourceFreshnessPanel />)
    expect(container.firstChild).toBeNull()
  })
})
