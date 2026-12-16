import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { type JSX, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkSourceState } from '../../shared/work-view'
import { notifyReadinessChanged } from './readiness-refresh'
import type { SettingsFocusTarget } from './settings-focus'
import { SetupStrip } from './setup-strip'

const source = (
  id: WorkSourceState['id'],
  overrides: Partial<WorkSourceState> = {},
): WorkSourceState => ({
  id,
  status: 'quiet',
  count: 0,
  note: '',
  configured: true,
  ...overrides,
})

interface DeskMock {
  getArrivalState: ReturnType<typeof vi.fn>
  getAiReadiness: ReturnType<typeof vi.fn>
  getWorkView: ReturnType<typeof vi.fn>
  getMailState: ReturnType<typeof vi.fn>
  pickDataSource: ReturnType<typeof vi.fn>
  setDataSource: ReturnType<typeof vi.fn>
  activateSampleDesk: ReturnType<typeof vi.fn>
  clearSampleDesk: ReturnType<typeof vi.fn>
  pollMail: ReturnType<typeof vi.fn>
}

const installDesk = (
  overrides: {
    completed?: boolean
    aiStatus?: string
    sources?: WorkSourceState[]
    sample?: boolean
    mailState?: string
  } = {},
): DeskMock => {
  const desk: DeskMock = {
    getArrivalState: vi.fn(async () => ({
      ok: true as const,
      data: { completed: overrides.completed ?? true },
    })),
    getAiReadiness: vi.fn(async () => ({
      ok: true as const,
      data: { status: overrides.aiStatus ?? 'no-key' },
    })),
    getWorkView: vi.fn(async () => ({
      ok: true as const,
      data: {
        generatedAt: 1,
        note: '',
        sources: overrides.sources ?? [
          source('workbook', {
            status: 'unavailable',
            note: 'No data folder is set.',
            configured: false,
          }),
          source('calendar', { status: 'unavailable', configured: false }),
          source('mail'),
        ],
        items: [],
        sample: overrides.sample ?? false,
      },
    })),
    getMailState: vi.fn(async () => ({
      ok: true as const,
      data: {
        status: {
          state: overrides.mailState ?? 'unconfigured',
          folder: null,
          checkedAt: null,
          messages: 0,
          unparsed: 0,
          filed: 0,
          lastError: '',
        },
        templateUrl: '',
        importUrl: '',
        signInUrl: '',
      },
    })),
    pickDataSource: vi.fn(async () => ({ ok: true as const, data: { path: 'C:/picked' } })),
    setDataSource: vi.fn(async () => ({ ok: true as const, data: { path: 'C:/picked' } })),
    activateSampleDesk: vi.fn(async () => ({
      ok: true as const,
      data: { path: 'C:/sample', active: true },
    })),
    clearSampleDesk: vi.fn(async () => ({ ok: true as const, data: { cleared: true } })),
    pollMail: vi.fn(async () => ({
      ok: true as const,
      data: {
        status: {
          state: 'unconfigured',
          folder: null,
          checkedAt: null,
          messages: 0,
          unparsed: 0,
          filed: 0,
          lastError: '',
        },
        templateUrl: '',
        importUrl: '',
        signInUrl: '',
      },
    })),
  }
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  return desk
}

/** Holds dismissal the way App does: in-memory state, nothing persisted. */
function Harness({
  onOpenSettings,
}: {
  readonly onOpenSettings: (focus: SettingsFocusTarget) => boolean
}): JSX.Element {
  const [dismissed, setDismissed] = useState(false)
  return (
    <SetupStrip
      dismissed={dismissed}
      onDismiss={() => setDismissed(true)}
      onOpenSettings={onOpenSettings}
    />
  )
}

const readyDesk = {
  sources: [
    source('workbook', { status: 'ready', count: 1 }),
    source('calendar', { status: 'quiet', configured: false }),
    source('mail', { status: 'ready', count: 1 }),
  ],
  aiStatus: 'ready',
  mailState: 'watching',
}

beforeEach(() => {
  vi.restoreAllMocks()
})

describe('SetupStrip', () => {
  it('stays hidden while the first-run modal is still open (arrival not completed)', async () => {
    installDesk({ completed: false })
    render(<Harness onOpenSettings={() => true} />)

    await waitFor(() => expect(screen.queryByText('Get started')).toBeNull())
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull()
  })

  it('shows the three steps and the sample offer after arrival when nothing is set up', async () => {
    installDesk()
    render(<Harness onOpenSettings={() => true} />)

    expect(await screen.findByText('Get started')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add AI key' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Choose folder' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Connect Outlook' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try sample data' })).toBeTruthy()
    expect(screen.getByText(/calendar file connects separately/i)).toBeTruthy()
  })

  it('hides itself for the session on Not now, and a fresh session shows it again', async () => {
    installDesk()
    const first = render(<Harness onOpenSettings={() => true} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
    await waitFor(() => expect(screen.queryByText('Get started')).toBeNull())
    first.unmount()

    render(<Harness onOpenSettings={() => true} />)
    expect(await screen.findByText('Get started')).toBeTruthy()
  })

  it('disappears once AI, a real workbook and real mail are all done', async () => {
    installDesk(readyDesk)
    render(<Harness onOpenSettings={() => true} />)

    await waitFor(() => expect(screen.queryByText('Get started')).toBeNull())
  })

  it('marks only the real done steps and routes actions to existing surfaces', async () => {
    const onOpenSettings = vi.fn(() => true)
    installDesk({
      aiStatus: 'ready',
      mailState: 'unconfigured',
      sources: [
        source('workbook', { status: 'ready', count: 1 }),
        source('calendar'),
        source('mail'),
      ],
    })
    render(<Harness onOpenSettings={onOpenSettings} />)

    await screen.findByText('Get started')
    expect(document.body.textContent).toContain('AI: done')
    expect(document.body.textContent).toContain('Workbook: done')
    expect(screen.queryByRole('button', { name: 'Add AI key' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Choose folder' })).toBeNull()
    // No sample offer once a real workbook exists.
    expect(screen.queryByRole('button', { name: 'Try sample data' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Connect Outlook' }))
    expect(onOpenSettings).toHaveBeenCalledWith('mail')
  })

  it('routes the AI step to the ai-key settings focus', async () => {
    const onOpenSettings = vi.fn(() => true)
    installDesk()
    render(<Harness onOpenSettings={onOpenSettings} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Add AI key' }))
    expect(onOpenSettings).toHaveBeenCalledWith('ai-key')
  })

  it('chooses the workbook folder through the existing picker flow', async () => {
    const desk = installDesk()
    render(<Harness onOpenSettings={() => true} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Choose folder' }))

    await waitFor(() => expect(desk.setDataSource).toHaveBeenCalledWith('C:/picked'))
  })

  it('clears the sample unconditionally when choosing a folder, even when the last read said inactive', async () => {
    // The mocked work view reports sampleActive false, so a conditional clear
    // keyed on the last async read would skip the clear entirely. The sample
    // may have been activated outside the strip since that read.
    const desk = installDesk({ sample: false })
    render(<Harness onOpenSettings={() => true} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Choose folder' }))

    await waitFor(() => expect(desk.clearSampleDesk).toHaveBeenCalled())
    // The mail watch is polled after the clear, before the strip re-reads.
    await waitFor(() => expect(desk.pollMail).toHaveBeenCalled())
    const clearOrder = desk.clearSampleDesk.mock.invocationCallOrder[0] ?? 0
    const pollOrder = desk.pollMail.mock.invocationCallOrder[0] ?? 0
    expect(pollOrder).toBeGreaterThan(clearOrder)
  })

  it('never marks sample workbook or sample mail done, and offers Hide while sample is active', async () => {
    const desk = installDesk({ ...readyDesk, sample: true })
    render(<Harness onOpenSettings={() => true} />)

    expect(await screen.findByText(/You are looking at sample data/)).toBeTruthy()
    expect(document.body.textContent).toContain('AI: done')
    expect(document.body.textContent).not.toContain('Workbook: done')
    expect(document.body.textContent).not.toContain('Connect Outlook: done')
    expect(screen.getByRole('button', { name: 'Choose folder' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Connect Outlook' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try sample data' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Hide sample data' }))
    await waitFor(() => expect(desk.clearSampleDesk).toHaveBeenCalled())
  })

  it('activates the sample desk from the offer', async () => {
    const desk = installDesk()
    render(<Harness onOpenSettings={() => true} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Try sample data' }))
    await waitFor(() => expect(desk.activateSampleDesk).toHaveBeenCalled())
  })

  it('polls mail after hiding the sample, so stale sample mail never reads as done', async () => {
    const desk = installDesk({ ...readyDesk, sample: true })
    render(<Harness onOpenSettings={() => true} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Hide sample data' }))

    await waitFor(() => expect(desk.clearSampleDesk).toHaveBeenCalled())
    await waitFor(() => expect(desk.pollMail).toHaveBeenCalled())
    const clearOrder = desk.clearSampleDesk.mock.invocationCallOrder[0] ?? 0
    const pollOrder = desk.pollMail.mock.invocationCallOrder[0] ?? 0
    expect(pollOrder).toBeGreaterThan(clearOrder)
  })

  it('hides the sample offer while a real mail folder sits in error', async () => {
    installDesk({ mailState: 'error' })
    render(<Harness onOpenSettings={() => true} />)

    expect(await screen.findByText('Get started')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try sample data' })).toBeNull()
  })

  it('keeps a connected real calendar connected in the sample offer copy', async () => {
    installDesk({
      sources: [
        source('workbook', {
          status: 'unavailable',
          note: 'No data folder is set.',
          configured: false,
        }),
        source('calendar', { status: 'ready', count: 1, configured: true }),
        source('mail'),
      ],
    })
    render(<Harness onOpenSettings={() => true} />)

    expect(await screen.findByRole('button', { name: 'Try sample data' })).toBeTruthy()
    expect(screen.getByText(/Your connected calendar stays connected/)).toBeTruthy()
    expect(document.body.textContent).not.toContain('sample workbook, calendar and mail')
  })

  it('keeps the last good state when one read fails transiently', async () => {
    const desk = installDesk({ aiStatus: 'ready' })
    render(<Harness onOpenSettings={() => true} />)

    expect(await screen.findByText('Get started')).toBeTruthy()
    expect(document.body.textContent).toContain('AI: done')

    desk.getAiReadiness.mockRejectedValueOnce(new Error('transient'))
    notifyReadinessChanged()

    await waitFor(() => expect(desk.getAiReadiness.mock.calls.length).toBeGreaterThan(1))
    // The strip stays, with the prior AI value kept for the failed read.
    expect(screen.queryByText('Get started')).toBeTruthy()
    expect(document.body.textContent).toContain('AI: done')
  })

  it('tolerates an undefined bridge method without an unhandled rejection', async () => {
    const desk = installDesk()
    ;(desk as unknown as { getMailState: unknown }).getMailState = undefined
    render(<Harness onOpenSettings={() => true} />)

    // Arrival succeeded, so the strip shows with the mail step unknown (not done).
    expect(await screen.findByText('Get started')).toBeTruthy()
    expect(document.body.textContent).not.toContain('Connect Outlook: done')
    expect(screen.getByRole('button', { name: 'Connect Outlook' })).toBeTruthy()
    // Mail state is unknown, so the sample offer must not appear.
    expect(screen.queryByRole('button', { name: 'Try sample data' })).toBeNull()
  })

  it('withholds the sample offer on first load when the work view read fails', async () => {
    const desk = installDesk()
    ;(desk as unknown as { getWorkView: unknown }).getWorkView = undefined
    render(<Harness onOpenSettings={() => true} />)

    // Arrival succeeded, so the strip shows with the workbook step unknown.
    expect(await screen.findByText('Get started')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Choose folder' })).toBeTruthy()
    expect(document.body.textContent).not.toContain('Workbook: done')
    // Workbook presence is unknown, so the sample offer must not appear.
    expect(screen.queryByRole('button', { name: 'Try sample data' })).toBeNull()
    expect(document.body.textContent).not.toContain('Nothing real is connected')
  })

  it('reveals the sample offer once a revision-triggered re-read confirms absent mail state', async () => {
    const desk = installDesk()
    desk.getMailState.mockRejectedValueOnce(new Error('mail read failed'))
    render(<Harness onOpenSettings={() => true} />)

    expect(await screen.findByText('Get started')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try sample data' })).toBeNull()

    notifyReadinessChanged()

    // The re-read succeeds with mail unconfigured and no workbook, so the
    // offer appears now that both sources are known.
    expect(await screen.findByRole('button', { name: 'Try sample data' })).toBeTruthy()
  })

  it('tolerates a bridge method that throws synchronously without an unhandled rejection', async () => {
    const desk = installDesk()
    desk.getAiReadiness.mockImplementation(() => {
      throw new Error('sync boom')
    })
    render(<Harness onOpenSettings={() => true} />)

    expect(await screen.findByText('Get started')).toBeTruthy()
    expect(document.body.textContent).not.toContain('AI: done')
    expect(screen.getByRole('button', { name: 'Add AI key' })).toBeTruthy()
  })

  it('shows the strip on first load when arrival succeeds but the AI read rejects', async () => {
    const desk = installDesk()
    desk.getAiReadiness.mockRejectedValue(new Error('ai read failed'))
    render(<Harness onOpenSettings={() => true} />)

    expect(await screen.findByText('Get started')).toBeTruthy()
    expect(document.body.textContent).not.toContain('AI: done')
    expect(screen.getByRole('button', { name: 'Add AI key' })).toBeTruthy()
  })

  it('stays hidden on first load when the arrival read itself rejects', async () => {
    const desk = installDesk()
    desk.getArrivalState.mockRejectedValue(new Error('arrival read failed'))
    render(<Harness onOpenSettings={() => true} />)

    await waitFor(() => expect(desk.getArrivalState).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByText('Get started')).toBeNull())
  })

  it('does not keep mail done when a fresh sample read arrives and the mail read fails', async () => {
    const desk = installDesk({ mailState: 'watching' })
    render(<Harness onOpenSettings={() => true} />)

    expect(await screen.findByText('Get started')).toBeTruthy()
    expect(document.body.textContent).toContain('Connect Outlook: done')

    desk.getWorkView.mockResolvedValue({
      ok: true as const,
      data: {
        generatedAt: 1,
        note: '',
        sources: [
          source('workbook', { status: 'unavailable', configured: false }),
          source('calendar', { status: 'unavailable', configured: false }),
          source('mail'),
        ],
        items: [],
        sample: true,
      },
    })
    desk.getMailState.mockRejectedValueOnce(new Error('mail read failed'))
    notifyReadinessChanged()

    expect(await screen.findByText(/You are looking at sample data/)).toBeTruthy()
    expect(document.body.textContent).not.toContain('Connect Outlook: done')
  })

  it('reports success when the mail poll rejects after a successful clear', async () => {
    const desk = installDesk({ ...readyDesk, sample: true })
    render(<Harness onOpenSettings={() => true} />)

    expect(await screen.findByText(/You are looking at sample data/)).toBeTruthy()
    desk.pollMail.mockRejectedValue(new Error('poll failed'))

    fireEvent.click(screen.getByRole('button', { name: 'Hide sample data' }))

    await waitFor(() => expect(desk.pollMail).toHaveBeenCalled())
    const clearOrder = desk.clearSampleDesk.mock.invocationCallOrder[0] ?? 0
    const pollOrder = desk.pollMail.mock.invocationCallOrder[0] ?? 0
    expect(pollOrder).toBeGreaterThan(clearOrder)
    // The action completed (button no longer busy) with no error alert: the
    // successful clear is not reported as failed because the poll failed.
    expect(await screen.findByRole('button', { name: 'Hide sample data' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('hides the sample without an error alert when the mail poll fulfils not-ok after a successful clear', async () => {
    const desk = installDesk({ ...readyDesk, sample: true })
    render(<Harness onOpenSettings={() => true} />)

    expect(await screen.findByText(/You are looking at sample data/)).toBeTruthy()
    desk.pollMail.mockResolvedValue({ ok: false, error: { message: 'poll not ok' } })

    fireEvent.click(screen.getByRole('button', { name: 'Hide sample data' }))

    await waitFor(() => expect(desk.pollMail).toHaveBeenCalled())
    // The run finishes and bumps a re-read after the ignored poll result.
    await waitFor(() => expect(desk.getWorkView.mock.calls.length).toBeGreaterThan(1))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: 'Hide sample data' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Hide sample data' })).not.toBeDisabled()
  })
})
