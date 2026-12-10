import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { SettingEntry } from '../../shared/ipc-contract'
import { SETTING_DEFINITIONS } from '../../shared/settings'
import { SettingsView } from './settings-view'

const entries: SettingEntry[] = [
  { key: 'endpoint_enabled', kind: 'boolean', value: true },
  { key: 'excel_enabled', kind: 'boolean', value: true },
  { key: 'daily_cap', kind: 'choice', value: 3, options: [3, 1, 0] },
  { key: 'llm_base', kind: 'text', value: '' },
  { key: 'llm_key', kind: 'secret', value: null, hasValue: false },
]

const install = (overrides: Record<string, unknown> = {}) => {
  const desk = {
    listSettings: vi.fn(async () => ({ ok: true, data: entries })),
    setSetting: vi.fn(async ({ key, value }: { key: string; value: unknown }) => ({
      ok: true,
      data: { ...(entries.find((entry) => entry.key === key) as SettingEntry), value },
    })),
    setSecret: vi.fn(async () => ({ ok: true, data: { name: 'ai-provider-key' } })),
    ...overrides,
  }
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  return desk
}

const rowOf = (element: HTMLElement) => {
  const row = element.closest('[data-setting-key]')
  if (!(row instanceof HTMLElement)) throw new Error('setting row missing')
  return within(row)
}

describe('SettingsView', () => {
  it('renders every kind of setting with its effective value', async () => {
    install()
    render(<SettingsView />)

    expect(await screen.findByRole('checkbox', { name: 'Sales workbook watching' })).toBeChecked()
    expect(screen.getByRole('combobox', { name: 'Notifications per day' })).toHaveValue('3')
    expect(screen.getByLabelText('AI endpoint')).toHaveValue('')
    expect(screen.getByLabelText(/^AI key/)).toHaveAttribute('type', 'password')
    expect(screen.getByText('Not saved')).toBeInTheDocument()
  })

  it('renders a control for every key except the update channel', async () => {
    const all: SettingEntry[] = SETTING_DEFINITIONS.map((definition) => ({
      key: definition.key,
      kind: definition.kind,
      value: definition.kind === 'secret' ? null : definition.defaultValue,
      ...(definition.options ? { options: [...definition.options] } : {}),
      ...(definition.kind === 'secret' ? { hasValue: false } : {}),
    }))
    install({ listSettings: vi.fn(async () => ({ ok: true, data: all })) })
    const { container } = render(<SettingsView />)

    await screen.findByRole('heading', { name: 'Preferences' })

    expect(container.querySelectorAll('[data-setting-key]')).toHaveLength(46)
    expect(screen.queryByRole('heading', { name: 'Other' })).not.toBeInTheDocument()
    expect(container.querySelectorAll('[data-setting-inert]')).toHaveLength(42)
    expect(container.querySelector('[data-setting-parity]')).toBeInTheDocument()
    expect(screen.getByText('Stored for parity (42)')).toBeInTheDocument()
    const parity = container.querySelector('[data-setting-parity]')
    expect(
      parity?.querySelectorAll(
        'input:not([disabled]), select:not([disabled]), button:not([disabled])',
      ),
    ).toHaveLength(0)
    // The Updates panel owns that region name; a second region called Updates
    // makes the settings surface ambiguous to a screen reader and to e2e.
    expect(container.querySelector('[aria-label="Updates"]')).toBeNull()
    expect(container.querySelector('[aria-label="Your AI (stored for parity)"]')).not.toBeNull()
  })

  it('saves a toggle at once and shows what the main process stored', async () => {
    const desk = install()
    render(<SettingsView />)

    fireEvent.click(
      await screen.findByRole('checkbox', { name: 'AI calls (assistant and research)' }),
    )

    await waitFor(() =>
      expect(desk.setSetting).toHaveBeenCalledWith({ key: 'endpoint_enabled', value: false }),
    )
    expect(await screen.findByRole('status')).toHaveTextContent(
      'AI calls (assistant and research) saved.',
    )
    expect(
      screen.getByRole('checkbox', { name: 'AI calls (assistant and research)' }),
    ).not.toBeChecked()
  })

  it('nests a dependent row under its parent and disables it when the parent is off', async () => {
    install({
      listSettings: vi.fn(async () => ({
        ok: true,
        data: entries.map((entry) =>
          entry.key === 'endpoint_enabled' ? { ...entry, value: false } : entry,
        ),
      })),
    })
    const { container } = render(<SettingsView />)

    const endpoint = await screen.findByLabelText('AI endpoint')
    expect(endpoint).toBeDisabled()
    expect(container.querySelector('[data-setting-parent-off]')).toHaveTextContent(
      'Turn on AI calls (assistant and research) to use this.',
    )
  })

  it('saves a choice at once and shows the stored value', async () => {
    const desk = install()
    render(<SettingsView />)

    fireEvent.change(await screen.findByRole('combobox', { name: 'Notifications per day' }), {
      target: { value: '1' },
    })

    await waitFor(() =>
      expect(desk.setSetting).toHaveBeenCalledWith({ key: 'daily_cap', value: 1 }),
    )
    expect(screen.getByRole('combobox', { name: 'Notifications per day' })).toHaveValue('1')
  })

  it('saves a text value only from its own row action', async () => {
    const desk = install()
    render(<SettingsView />)

    const field = await screen.findByLabelText('AI endpoint')
    fireEvent.change(field, { target: { value: 'https://next.example/v1' } })
    expect(desk.setSetting).not.toHaveBeenCalled()
    fireEvent.click(rowOf(field).getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(desk.setSetting).toHaveBeenCalledWith({
        key: 'llm_base',
        value: 'https://next.example/v1',
      }),
    )
  })

  it('keeps a failed text save visible instead of dropping the draft', async () => {
    install({
      setSetting: vi.fn(async () => ({
        ok: false,
        error: { code: 'INVALID_PAYLOAD', message: 'llm_base must be text.' },
      })),
    })
    render(<SettingsView />)

    const field = await screen.findByLabelText('AI endpoint')
    fireEvent.change(field, { target: { value: 'not a url' } })
    fireEvent.click(rowOf(field).getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('llm_base must be text.')
    expect(field).toHaveValue('not a url')
  })

  it('sends a secret through the encrypted store and never through settings', async () => {
    const desk = install()
    render(<SettingsView />)

    const field = await screen.findByLabelText(/^AI key/)
    fireEvent.change(field, { target: { value: 'sk-new' } })
    fireEvent.click(rowOf(field).getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(desk.setSecret).toHaveBeenCalledWith('ai-provider-key', 'sk-new'))
    expect(desk.setSetting).not.toHaveBeenCalled()
    expect(await screen.findByText('Saved')).toBeInTheDocument()
  })

  it('keeps a failed secret draft so the key can be retried', async () => {
    install({
      setSecret: vi.fn(async () => ({
        ok: false,
        error: { code: 'INTERNAL', message: 'The key could not be saved.' },
      })),
    })
    render(<SettingsView />)

    const field = await screen.findByLabelText(/^AI key/)
    fireEvent.change(field, { target: { value: 'sk-retry' } })
    fireEvent.click(rowOf(field).getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('The key could not be saved.')
    expect(field).toHaveValue('sk-retry')
    expect(screen.getByText('Not saved')).toBeInTheDocument()
  })

  it('shows a typed failure instead of pretending the change was saved', async () => {
    install({
      setSetting: vi.fn(async () => ({
        ok: false,
        error: { code: 'INVALID_PAYLOAD', message: 'daily_cap must be one of 3, 1, 0.' },
      })),
    })
    render(<SettingsView />)

    fireEvent.change(await screen.findByRole('combobox', { name: 'Notifications per day' }), {
      target: { value: '1' },
    })

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-error-code', 'INVALID_PAYLOAD')
    expect(alert).toHaveTextContent('daily_cap must be one of 3, 1, 0.')
  })
})
