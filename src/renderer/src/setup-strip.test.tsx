import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { type JSX, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkSourceState } from '../../shared/work-view'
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
  }
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  return desk
}

/** Holds dismissal the way App does: in-memory state, nothing persisted. */
function Harness({
  onOpenSettings,
}: {
  readonly onOpenSettings: (focus: 'ai-key' | 'mail') => boolean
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
})
