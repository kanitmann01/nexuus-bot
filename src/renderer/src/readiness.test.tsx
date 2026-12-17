import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiReadinessResult, AiReadinessStatus, SettingEntry } from '../../shared/ipc-contract'
import type { WorkSourceState } from '../../shared/work-view'
import { deriveReadiness, ReadinessPill } from './readiness'
import { notifyReadinessChanged } from './readiness-refresh'
import { SettingsView } from './settings-view'
import { useWorkViewSnapshot } from './use-work-view-snapshot'

const readySources: WorkSourceState[] = [
  { id: 'workbook', status: 'quiet', count: 0, note: 'No workbook changes.', configured: true },
  { id: 'calendar', status: 'quiet', count: 0, note: 'Nothing on the calendar.', configured: true },
  { id: 'mail', status: 'quiet', count: 0, note: 'No unread messages.', configured: true },
]
const unavailableCalendar: WorkSourceState[] = readySources.map((source) =>
  source.id === 'calendar'
    ? { ...source, status: 'unavailable', note: 'The calendar file was not found.' }
    : source,
)
const unconfiguredCalendar: WorkSourceState = {
  id: 'calendar',
  status: 'unavailable',
  count: 0,
  note: 'No calendar is connected.',
  configured: false,
}

const settingsEntries = (base = ''): SettingEntry[] => [
  { key: 'endpoint_enabled', kind: 'boolean', value: true },
  { key: 'llm_base', kind: 'text', value: base },
  { key: 'llm_model', kind: 'text', value: '' },
  { key: 'llm_key', kind: 'secret', value: null, hasValue: false },
]

const readiness = (status: AiReadinessStatus): AiReadinessResult => ({
  ok: true,
  data: { status },
})

const workView = (sources: WorkSourceState[], sample = false) => ({
  ok: true as const,
  data: { generatedAt: 1, note: 'Sources read.', sources, items: [], sample },
})

const installDesk = (overrides: Record<string, unknown> = {}) => {
  const desk = {
    getAiReadiness: vi.fn(async () => readiness('ready')),
    getWorkView: vi.fn(async () => workView(readySources)),
    listSettings: vi.fn(async () => ({ ok: true as const, data: settingsEntries() })),
    setSetting: vi.fn(async ({ key, value }: { key: string; value: unknown }) => ({
      ok: true as const,
      data: { key, kind: 'text' as const, value: value as string },
    })),
    setSecret: vi.fn(async () => ({ ok: true as const, data: { name: 'ai-provider-key' } })),
    ...overrides,
  }
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  return desk
}

function MountedReadinessPill() {
  const { settled } = useWorkViewSnapshot()
  return <ReadinessPill work={settled} />
}

const pill = (): HTMLElement => {
  const element = document.querySelector<HTMLElement>('[data-readiness]')
  if (!element) throw new Error('readiness pill missing')
  return element
}

const detail = (): string =>
  document.querySelector<HTMLElement>('[data-readiness-detail]')?.textContent ?? ''

beforeEach(() => {
  vi.restoreAllMocks()
})

describe('deriveReadiness', () => {
  const ai = { status: 'ready' as const }
  const sources = { status: 'ready' as const, sources: readySources }

  it('is Ready only when the AI connection and every configured source are available', () => {
    expect(deriveReadiness(ai, sources)).toMatchObject({ state: 'ready', label: 'Ready' })
  })

  // Pins the product rule: a source that was never set up is not a degradation.
  it('stays Ready with an unconfigured calendar that the combined view reports unavailable', () => {
    expect(
      deriveReadiness(ai, {
        status: 'ready',
        sources: [unconfiguredCalendar],
      }),
    ).toMatchObject({ state: 'ready', label: 'Ready' })
  })

  it('is Partial when the AI connection is missing but sources are available', () => {
    expect(deriveReadiness({ status: 'no-endpoint' }, sources)).toMatchObject({
      state: 'partial',
      label: 'Partial',
      detail: expect.stringContaining('No AI endpoint is saved.'),
    })
  })

  it('is Partial when the AI connection is ready but a configured source is unavailable', () => {
    expect(deriveReadiness(ai, { status: 'ready', sources: unavailableCalendar })).toMatchObject({
      state: 'partial',
      label: 'Partial',
      detail: expect.stringContaining('The calendar is unavailable.'),
    })
  })

  it('is Setup needed when neither half is available, with grammatical copy', () => {
    const result = deriveReadiness(
      { status: 'no-key' },
      { status: 'ready', sources: unavailableCalendar },
    )
    expect(result).toMatchObject({ state: 'setup', label: 'Setup needed' })
    expect(result.detail).toBe('No AI key is saved. The calendar is unavailable.')
  })

  it('joins several unavailable sources without a stray capital or comma', () => {
    const result = deriveReadiness(ai, {
      status: 'ready',
      sources: readySources.map((source) => ({ ...source, status: 'unavailable' as const })),
    })
    expect(result.detail).toBe('The workbook, the calendar and mail are unavailable.')
  })

  it('never claims readiness while the first source reading is pending', () => {
    expect(deriveReadiness(ai, { status: 'idle', sources: [] })).toMatchObject({
      state: 'checking',
      label: 'Checking…',
    })
  })

  it('never says Ready while sample data is active, even when both halves look ready', () => {
    expect(deriveReadiness(ai, { ...sources, sample: true })).toMatchObject({
      state: 'partial',
      label: 'Partial',
      detail: expect.stringContaining('sample data'),
    })
  })

  it('is Setup needed with a sample detail when neither half is ready on sample data', () => {
    const result = deriveReadiness(
      { status: 'no-key' },
      { status: 'ready', sources: unavailableCalendar, sample: true },
    )
    expect(result).toMatchObject({ state: 'setup', label: 'Setup needed' })
    expect(result.detail).toContain('sample data')
    expect(result.detail).toContain('No AI key is saved.')
  })

  it('names an unreadable stored key instead of treating it as missing', () => {
    expect(deriveReadiness({ status: 'unreadable-key' }, sources)).toMatchObject({
      state: 'partial',
      detail: expect.stringContaining('The saved AI key could not be read.'),
    })
  })
})

describe('ReadinessPill', () => {
  it('shows Ready with a configured AI connection and no degraded source', async () => {
    installDesk()
    render(<MountedReadinessPill />)

    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'ready'))
    expect(pill().textContent).toBe('Ready')
  })

  it('never claims Ready on sample data read from the work view', async () => {
    installDesk({ getWorkView: vi.fn(async () => workView(readySources, true)) })
    render(<MountedReadinessPill />)

    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'partial'))
    expect(detail()).toContain('sample data')
  })

  it('never claims Ready for an unreadable stored key', async () => {
    installDesk({ getAiReadiness: vi.fn(async () => readiness('unreadable-key')) })
    render(<MountedReadinessPill />)

    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'partial'))
    expect(detail()).toContain('The saved AI key could not be read.')
  })

  it('does not claim Ready when a configured source is unavailable', async () => {
    installDesk({ getWorkView: vi.fn(async () => workView(unavailableCalendar)) })
    render(<MountedReadinessPill />)

    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'partial'))
    expect(detail()).toContain('The calendar is unavailable.')
  })

  it('recovers when a source becomes available again', async () => {
    const getWorkView = vi
      .fn()
      .mockResolvedValueOnce(workView(unavailableCalendar))
      .mockResolvedValue(workView(readySources))
    installDesk({ getWorkView })
    render(<MountedReadinessPill />)
    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'partial'))

    act(() => notifyReadinessChanged())

    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'ready'))
  })

  // Pins the no-flash rule: a refresh keeps the last reading while it is in flight.
  it('keeps the last reading while a refresh is pending', async () => {
    let resolveRead: (value: ReturnType<typeof workView>) => void = () => {}
    const pending = new Promise<ReturnType<typeof workView>>((resolve) => {
      resolveRead = resolve
    })
    const getWorkView = vi
      .fn()
      .mockResolvedValueOnce(workView(readySources))
      .mockReturnValueOnce(pending)
    installDesk({ getWorkView })
    render(<MountedReadinessPill />)
    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'ready'))

    act(() => notifyReadinessChanged())
    expect(pill()).toHaveAttribute('data-readiness', 'ready')

    await act(async () => resolveRead(workView(readySources)))
  })

  it('re-reads readiness when Settings saves a change', async () => {
    let base = ''
    installDesk({
      getAiReadiness: vi.fn(async () => readiness(base ? 'ready' : 'no-endpoint')),
      listSettings: vi.fn(async () => ({ ok: true as const, data: settingsEntries(base) })),
      setSetting: vi.fn(async ({ key, value }: { key: string; value: unknown }) => {
        if (key === 'llm_base') base = String(value)
        return { ok: true as const, data: { key, kind: 'text' as const, value: value as string } }
      }),
    })
    render(
      <>
        <SettingsView />
        <MountedReadinessPill />
      </>,
    )
    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'partial'))

    const field = await screen.findByRole('textbox', { name: 'Base URL' })
    fireEvent.change(field, { target: { value: 'http://127.0.0.1:11434/v1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }))

    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'ready'))
  })

  // Pins the partial-save case: the base URL is stored, the model is refused.
  it('re-reads readiness when only the first endpoint field was saved', async () => {
    let base = ''
    installDesk({
      getAiReadiness: vi.fn(async () => readiness(base ? 'ready' : 'no-endpoint')),
      listSettings: vi.fn(async () => ({ ok: true as const, data: settingsEntries(base) })),
      setSetting: vi.fn(async ({ key, value }: { key: string; value: unknown }) => {
        if (key === 'llm_base') {
          base = String(value)
          return { ok: true as const, data: { key, kind: 'text' as const, value: base } }
        }
        return {
          ok: false as const,
          error: { code: 'INVALID_PAYLOAD' as const, message: 'The request payload is not valid.' },
        }
      }),
    })
    render(
      <>
        <SettingsView />
        <MountedReadinessPill />
      </>,
    )
    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'partial'))

    fireEvent.change(await screen.findByRole('textbox', { name: 'Base URL' }), {
      target: { value: 'http://127.0.0.1:11434/v1' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: 'Model' }), {
      target: { value: 'local-model' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }))

    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'ready'))
  })
})
