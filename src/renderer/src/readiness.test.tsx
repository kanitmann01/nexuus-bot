import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SettingEntry } from '../../shared/ipc-contract'
import type { WorkSourceState } from '../../shared/work-view'
import { deriveReadiness, ReadinessPill } from './readiness'
import { notifyReadinessChanged, publishSources, resetReadinessSignals } from './readiness-signals'
import { SettingsView } from './settings-view'

const readySources: WorkSourceState[] = [
  { id: 'workbook', status: 'quiet', count: 0, note: 'No workbook changes.' },
  { id: 'calendar', status: 'quiet', count: 0, note: 'Nothing on the calendar.' },
  { id: 'mail', status: 'quiet', count: 0, note: 'No unread messages.' },
]
const unavailableSources: WorkSourceState[] = readySources.map((source) =>
  source.id === 'calendar'
    ? { ...source, status: 'unavailable', note: 'No calendar is connected.' }
    : source,
)

const entries = (base = 'http://127.0.0.1:11434/v1', hasKey = false): SettingEntry[] => [
  { key: 'endpoint_enabled', kind: 'boolean', value: true },
  { key: 'llm_base', kind: 'text', value: base },
  { key: 'llm_model', kind: 'text', value: '' },
  { key: 'llm_key', kind: 'secret', value: null, hasValue: hasKey },
]

const installDesk = (overrides: Record<string, unknown> = {}) => {
  const desk = {
    listSettings: vi.fn(async () => ({ ok: true as const, data: entries() })),
    getSecret: vi.fn(async () => ({
      ok: true as const,
      data: { name: 'ai-provider-key', value: 'sk-test' },
    })),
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

const pill = (): HTMLElement => {
  const element = document.querySelector<HTMLElement>('[data-readiness]')
  if (!element) throw new Error('readiness pill missing')
  return element
}

beforeEach(() => {
  resetReadinessSignals()
})

describe('deriveReadiness', () => {
  const ai = { status: 'ready' as const }
  const sources = { status: 'ready' as const, sources: readySources }

  it('is Ready only when the AI connection and every source are available', () => {
    expect(deriveReadiness(ai, sources)).toMatchObject({ state: 'ready', label: 'Ready' })
  })

  it('is Partial when the AI connection is missing but sources are available', () => {
    expect(deriveReadiness({ status: 'no-endpoint' }, sources)).toMatchObject({
      state: 'partial',
      label: 'Partial',
      detail: expect.stringContaining('No AI endpoint is saved.'),
    })
  })

  it('is Partial when the AI connection is ready but a source is unavailable', () => {
    expect(deriveReadiness(ai, { status: 'ready', sources: unavailableSources })).toMatchObject({
      state: 'partial',
      label: 'Partial',
      detail: expect.stringContaining('the calendar is unavailable.'),
    })
  })

  it('is Setup needed when neither half is available', () => {
    expect(
      deriveReadiness({ status: 'no-key' }, { status: 'ready', sources: unavailableSources }),
    ).toMatchObject({
      state: 'setup',
      label: 'Setup needed',
      detail: expect.stringContaining('No AI key is saved.'),
    })
  })

  it('never claims readiness while a source reading is still loading', () => {
    expect(deriveReadiness(ai, { status: 'loading', sources: [] })).toMatchObject({
      state: 'checking',
      label: 'Checking…',
    })
  })

  it('names an unreadable stored key instead of treating it as missing', () => {
    expect(deriveReadiness({ status: 'unreadable-key' }, sources)).toMatchObject({
      state: 'partial',
      detail: expect.stringContaining('The saved AI key could not be read.'),
    })
  })
})

describe('ReadinessPill', () => {
  it('needs no key for a local endpoint', async () => {
    installDesk({ listSettings: vi.fn(async () => ({ ok: true, data: entries() })) })
    act(() => publishSources({ status: 'ready', sources: readySources }))
    render(<ReadinessPill />)

    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'ready'))
  })

  it('treats a stored key that cannot be decrypted as not ready', async () => {
    installDesk({
      listSettings: vi.fn(async () => ({
        ok: true,
        data: entries('https://api.example.com/v1', true),
      })),
      getSecret: vi.fn(async () => ({
        ok: false as const,
        error: { code: 'INTERNAL' as const, message: 'The saved secret could not be read.' },
      })),
    })
    act(() => publishSources({ status: 'ready', sources: readySources }))
    render(<ReadinessPill />)

    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'partial'))
    expect(pill()).toHaveAttribute('title', expect.stringContaining('could not be read'))
  })

  it('re-reads the AI connection when Settings saves a change', async () => {
    let base = ''
    installDesk({
      listSettings: vi.fn(async () => ({ ok: true, data: entries(base) })),
      setSetting: vi.fn(async ({ key, value }: { key: string; value: unknown }) => {
        if (key === 'llm_base') base = String(value)
        return { ok: true as const, data: { key, kind: 'text' as const, value: value as string } }
      }),
    })
    act(() => publishSources({ status: 'ready', sources: readySources }))
    render(
      <>
        <SettingsView />
        <ReadinessPill />
      </>,
    )

    const field = await screen.findByLabelText('Base URL')
    fireEvent.change(field, { target: { value: 'http://127.0.0.1:11434/v1' } })
    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'partial'))

    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }))

    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'ready'))
  })

  it('recovers when a source becomes available again', async () => {
    installDesk()
    act(() => publishSources({ status: 'ready', sources: unavailableSources }))
    render(<ReadinessPill />)
    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'partial'))

    act(() => publishSources({ status: 'ready', sources: readySources }))
    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'ready'))
  })

  it('also reacts to a bare refresh signal', async () => {
    let base = ''
    installDesk({ listSettings: vi.fn(async () => ({ ok: true, data: entries(base) })) })
    act(() => publishSources({ status: 'ready', sources: readySources }))
    render(<ReadinessPill />)
    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'partial'))

    base = 'http://127.0.0.1:11434/v1'
    act(() => notifyReadinessChanged())

    await waitFor(() => expect(pill()).toHaveAttribute('data-readiness', 'ready'))
  })
})
