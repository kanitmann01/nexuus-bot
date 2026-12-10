import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DigestGetRequest } from '../../shared/digest'
import type {
  AppGetVersionResult,
  AppInfo,
  BriefIpcResult,
  DigestIpcResult,
  InboxListResult,
} from '../../shared/ipc-contract'
import { App } from './App'

const appInfo: AppInfo = {
  version: '1.2.3',
  electron: '45.6.1',
  chrome: '140.0.0.0',
  node: '24.0.0',
  platform: 'win32',
}

const getVersion = vi.fn(async (): Promise<AppGetVersionResult> => ({ ok: true, data: appInfo }))
const listInbox = vi.fn(async (): Promise<InboxListResult> => ({ ok: true, data: [] }))
const emptyBrief: BriefIpcResult = {
  ok: true,
  data: {
    generatedAt: 1_772_611_200_000,
    workbook: { status: 'no-baseline' },
    inbox: { unreadCount: 0, items: [] },
  },
}
const getBrief = vi.fn(async (): Promise<BriefIpcResult> => emptyBrief)
const emptyDigest: DigestIpcResult = {
  ok: true,
  data: {
    generatedAt: 1,
    note: 'Nothing in your digest yet.',
    commitments: [],
    changes: [],
    sources: [
      { id: 'workbook', status: 'quiet', count: 0, note: 'No workbook changes.' },
      { id: 'calendar', status: 'quiet', count: 0, note: 'Nothing on the calendar.' },
      { id: 'mail', status: 'quiet', count: 0, note: 'No unread messages.' },
    ],
  },
}
const getDigest = vi.fn<(request: DigestGetRequest) => Promise<DigestIpcResult>>(
  async () => emptyDigest,
)

beforeEach(() => {
  getVersion.mockReset()
  getVersion.mockResolvedValue({ ok: true, data: appInfo })
  listInbox.mockReset()
  listInbox.mockResolvedValue({ ok: true, data: [] })
  getBrief.mockReset()
  getBrief.mockResolvedValue(emptyBrief)
  getDigest.mockReset()
  getDigest.mockResolvedValue(emptyDigest)
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      getVersion,
      listInbox,
      getBrief,
      getWorkView: vi.fn(async () => ({
        ok: true as const,
        data: { generatedAt: 1, note: 'Nothing is waiting.', sources: [], items: [] },
      })),
      getDigest,
      getUpdateChannel: vi.fn(async () => ({ ok: true, data: { channel: 'alpha' } })),
      getUpdateState: vi.fn(async () => ({
        ok: true,
        data: { status: 'available', version: '2.0' },
      })),
      getUpdateFeed: vi.fn(async () => ({
        ok: true,
        data: { configured: true, host: 'updates.example.com' },
      })),
    },
  })
})

describe('desk shell', () => {
  it('opens on the desk view with the rail visible', () => {
    render(<App />)

    expect(screen.getByRole('navigation', { name: 'Desk navigation' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Desk' })).toBeInTheDocument()
  })

  it('renders the opening brief on the desk instead of the generic card', async () => {
    render(<App />)

    const brief = await screen.findByRole('region', { name: 'Opening brief' })
    await waitFor(() => expect(brief).toHaveAttribute('data-brief-state', 'no-baseline'))
    expect(screen.queryByText(/Desk is yours to shape/)).not.toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(getBrief).toHaveBeenCalledTimes(1)
  })

  it('does not ask for the brief or show it on the inbox view', async () => {
    render(<App />)
    await screen.findByRole('region', { name: 'Opening brief' })
    getBrief.mockClear()

    fireEvent.click(screen.getByRole('button', { name: 'Inbox' }))

    expect(await screen.findByText(/The inbox is empty/)).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Opening brief' })).not.toBeInTheDocument()
    expect(getBrief).not.toHaveBeenCalled()
  })

  it('switches the content area when a rail item is chosen', () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Memory' }))

    expect(screen.getByRole('heading', { level: 1, name: 'Memory' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Memory' })).toHaveAttribute('aria-current', 'page')
  })

  it('renders the inbox store when the inbox rail item is chosen', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Inbox' }))

    expect(await screen.findByText(/The inbox is empty/)).toBeInTheDocument()
    expect(listInbox).toHaveBeenCalledTimes(1)
  })

  it('keeps a dismissed update hidden when settings is reopened', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
    expect(screen.queryByRole('button', { name: 'Download' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Inbox' }))
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(
      await screen.findByText('Checks updates.example.com when you press Check'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Download' })).not.toBeInTheDocument()
  })

  it('omits from the digest exactly the entries the opening brief shows', async () => {
    getBrief.mockResolvedValue({
      ok: true,
      data: {
        ...emptyBrief.data,
        workbook: {
          status: 'ok',
          baselineCapturedAt: 1,
          windowCovered: true,
          counts: { added: 1, changed: 0, removed: 0 },
          highlights: [
            { kind: 'added', id: 'row-1', text: 'Acme', amountCents: '100', deltaCents: null },
          ],
        },
        inbox: {
          unreadCount: 1,
          items: [{ id: 'm-1', title: 'One', source: 'E2E', receivedAt: 1 }],
        },
      },
    })

    render(<App />)

    await screen.findByRole('region', { name: 'Opening brief' })
    await waitFor(() => {
      expect(getDigest).toHaveBeenCalledWith({
        omitEntries: ['workbook:added:row-1', 'mail:m-1'],
      })
    })
  })

  it('omits nothing when the opening brief errors, so the digest is not hidden', async () => {
    getBrief.mockResolvedValue({
      ok: false,
      error: { code: 'WORKBOOK_INVALID', message: 'The workbook could not be read.' },
    })

    render(<App />)

    await screen.findByText(/The opening brief could not be loaded/)
    await waitFor(() => {
      expect(getDigest).toHaveBeenCalled()
    })
    expect(getDigest.mock.calls.at(-1)?.[0]).toEqual({ omitEntries: [] })
  })

  it('shows the version reported by the main process in the footer', async () => {
    render(<App />)

    expect(await screen.findByText('Version 1.2.3')).toBeInTheDocument()
    expect(getVersion).toHaveBeenCalledTimes(1)
  })

  it('shows the typed envelope error instead of swallowing it', async () => {
    getVersion.mockResolvedValueOnce({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })

    render(<App />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The request payload is not valid.')
    expect(alert).toHaveAttribute('data-error-code', 'INVALID_PAYLOAD')
    expect(screen.queryByText(/^Version /)).not.toBeInTheDocument()
  })

  it('shows a typed error when the bridge rejects', async () => {
    getVersion.mockRejectedValueOnce(new Error('ipc unavailable in this test'))

    render(<App />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The main process did not respond.')
    expect(alert).toHaveAttribute('data-error-code', 'INTERNAL')
    expect(alert).not.toHaveTextContent('ipc unavailable in this test')
  })
})
