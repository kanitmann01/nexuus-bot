import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SettingEntry } from '../../shared/ipc-contract'
import { SETTING_DEFINITIONS } from '../../shared/settings'
import { SettingsView } from './settings-view'
import { THEME_KEY } from './theme'

const entries: SettingEntry[] = [
  { key: 'endpoint_enabled', kind: 'boolean', value: true },
  { key: 'excel_enabled', kind: 'boolean', value: true },
  { key: 'daily_cap', kind: 'choice', value: 3, options: [3, 1, 0] },
  { key: 'llm_base', kind: 'text', value: '' },
  { key: 'llm_model', kind: 'text', value: '' },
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
    chatWithModel: vi.fn(async () => ({ ok: true, data: { text: 'OK', model: 'gpt-4o-mini' } })),
    ...overrides,
  }
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  return desk
}

const scrollIntoView = vi.fn()

beforeEach(() => {
  localStorage.clear()
  delete document.documentElement.dataset.theme
  Element.prototype.scrollIntoView = scrollIntoView
  scrollIntoView.mockClear()
})

const rowOf = (element: HTMLElement) => {
  const row = element.closest('[data-setting-key]')
  if (!(row instanceof HTMLElement)) throw new Error('setting row missing')
  return within(row)
}

describe('SettingsView', () => {
  it('renders the settings this build reads with their effective value', async () => {
    install()
    render(<SettingsView />)

    expect(
      await screen.findByRole('checkbox', { name: 'AI calls (assistant and research)' }),
    ).toBeChecked()
    expect(screen.getByRole('combobox', { name: 'Provider' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Base URL' })).toHaveValue('')
    expect(screen.getByRole('textbox', { name: 'Model' })).toHaveValue('')
    expect(screen.getByLabelText(/^AI key/)).toHaveAttribute('type', 'password')
    expect(screen.getByText('Not saved')).toBeInTheDocument()
  })

  it('shows only the live keys and no stored-for-parity controls', async () => {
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

    // endpoint_enabled and llm_key are live rows; llm_base and llm_model live
    // inside the endpoint control and update_channel belongs to the Updates
    // panel. quiet_hours and daily_cap are the inbox suggestion budget rows.
    // agent_loop_minutes is the Agent card row.
    // memory_capture and memory_capture_assistant are the Memory section rows.
    expect(container.querySelectorAll('[data-setting-key]')).toHaveLength(7)
    expect(screen.getByRole('checkbox', { name: 'Memory capture' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Capture from the Assistant' })).toBeInTheDocument()
    expect(
      screen.getByRole('combobox', { name: 'Daily cap for suggestion notices' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/0 means inbox only/)).toBeInTheDocument()
    expect(container.querySelector('[data-setting-parity]')).toBeNull()
    expect(screen.queryByText(/Stored for parity/)).not.toBeInTheDocument()
    expect(screen.queryByText(/OS keychain/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Other 0\.1\.2 preferences/)).not.toBeInTheDocument()
    expect(
      screen.queryByRole('combobox', { name: 'Notifications per day' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('checkbox', { name: 'Sales workbook watching' }),
    ).not.toBeInTheDocument()
    // The Updates panel owns that region name; a second region called Updates
    // makes the settings surface ambiguous to a screen reader and to e2e.
    expect(container.querySelector('[aria-label="Updates"]')).toBeNull()
  })

  it('renders the Agent card with interval, last pass lines and steps', async () => {
    const loopEntry: SettingEntry = {
      key: 'agent_loop_minutes',
      kind: 'choice',
      value: 60,
      options: [60, 30, 240, 0],
    }
    const getLoopStatus = vi.fn(async () => ({
      ok: true,
      data: {
        enabled: true,
        intervalMinutes: 60,
        lastRunTs: 1_700_000_000_000,
        nextRunTs: 1_700_000_000_000 + 3_600_000,
        running: false,
        currentStep: null,
        lastOk: true,
        lastSteps: [
          { name: 'sources', ok: true, ms: 12, note: 'sources 3' },
          { name: 'recommend', ok: true, ms: 8, note: 'briefs 1' },
        ],
      },
    }))
    const runLoopNow = vi.fn(async () => ({ ok: true, data: { started: true } }))
    install({
      listSettings: vi.fn(async () => ({ ok: true, data: [...entries, loopEntry] })),
      setSetting: vi.fn(async ({ key, value }: { key: string; value: unknown }) => ({
        ok: true,
        data: { ...loopEntry, key, value },
      })),
      getLoopStatus,
      runLoopNow,
      onLoopChanged: vi.fn(() => () => {}),
    })
    render(<SettingsView />)

    const agent = await screen.findByRole('region', { name: 'Agent' })
    const interval = within(agent).getByRole('combobox', {
      name: 'Agent loop interval (minutes)',
    })
    expect(interval).toHaveValue('60')
    expect(await within(agent).findByText(/Last pass:/)).toBeInTheDocument()
    expect(within(agent).getByText(/Next pass:/)).toBeInTheDocument()
    expect(within(agent).getByText('sources: ok 12ms (sources 3)')).toBeInTheDocument()
    expect(within(agent).getByText('recommend: ok 8ms (briefs 1)')).toBeInTheDocument()

    fireEvent.change(interval, { target: { value: '30' } })
    await waitFor(() =>
      expect(
        (window.desk as unknown as { setSetting: ReturnType<typeof vi.fn> }).setSetting,
      ).toHaveBeenCalledWith({ key: 'agent_loop_minutes', value: 30 }),
    )

    fireEvent.click(within(agent).getByRole('button', { name: 'Run now' }))
    expect(await within(agent).findByText('Agent pass started.')).toBeInTheDocument()
    expect(runLoopNow).toHaveBeenCalledTimes(1)
  })

  it('shows the empty state in the Agent card before the first pass', async () => {
    install({
      getLoopStatus: vi.fn(async () => ({
        ok: true,
        data: {
          enabled: true,
          intervalMinutes: 60,
          lastRunTs: null,
          nextRunTs: 1_700_000_000_000,
          running: false,
          currentStep: null,
          lastOk: null,
          lastSteps: [],
        },
      })),
      onLoopChanged: vi.fn(() => () => {}),
    })
    render(<SettingsView />)

    const agent = await screen.findByRole('region', { name: 'Agent' })
    expect(within(agent).getByText('No pass has run yet.')).toBeInTheDocument()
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

  it('disables the endpoint control when the master switch is off', async () => {
    install({
      listSettings: vi.fn(async () => ({
        ok: true,
        data: entries.map((entry) =>
          entry.key === 'endpoint_enabled' ? { ...entry, value: false } : entry,
        ),
      })),
    })
    const { container } = render(<SettingsView />)

    expect(await screen.findByRole('textbox', { name: 'Base URL' })).toBeDisabled()
    expect(screen.getByRole('textbox', { name: 'Model' })).toBeDisabled()
    expect(screen.getByRole('combobox', { name: 'Provider' })).toBeDisabled()
    expect(container.querySelector('[data-setting-parent-off]')).toHaveTextContent(
      'Turn on AI calls (assistant and research) to use this.',
    )
  })

  it('saves the base URL only from the endpoint control action', async () => {
    const desk = install()
    render(<SettingsView />)

    const field = await screen.findByRole('textbox', { name: 'Base URL' })
    fireEvent.change(field, { target: { value: 'https://next.example/v1' } })
    expect(desk.setSetting).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }))

    await waitFor(() =>
      expect(desk.setSetting).toHaveBeenCalledWith({
        key: 'llm_base',
        value: 'https://next.example/v1',
      }),
    )
  })

  it('keeps a failed endpoint save visible instead of dropping the draft', async () => {
    install({
      setSetting: vi.fn(async () => ({
        ok: false,
        error: { code: 'INVALID_PAYLOAD', message: 'llm_base must be an http(s) URL.' },
      })),
    })
    render(<SettingsView />)

    const field = await screen.findByRole('textbox', { name: 'Base URL' })
    fireEvent.change(field, { target: { value: 'ftp://example.test/v1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Enter an http(s) URL, for example https://api.openai.com/v1.',
    )
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(field).toHaveValue('ftp://example.test/v1')
  })

  it('refuses a settings list that does not match the contract', async () => {
    install({
      listSettings: vi.fn(async () => ({
        ok: true,
        data: [{ key: 'llm_base', kind: 'not-a-kind', value: 'https://example.test' }],
      })),
    })
    render(<SettingsView />)

    expect(await screen.findByRole('alert')).toHaveTextContent('The settings answer was not valid.')
    expect(screen.queryByRole('textbox', { name: 'Base URL' })).not.toBeInTheDocument()
  })

  it('focuses the AI key input when Add AI key asked for it, even with Custom selected', async () => {
    install()
    const handled = vi.fn()
    render(<SettingsView focusTarget="ai-key" onFocusTargetHandled={handled} />)

    const field = await screen.findByLabelText(/^AI key/)
    await waitFor(() => expect(field).toHaveFocus())
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' })
    expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveValue('custom')
    expect(screen.getByRole('textbox', { name: 'Base URL' })).not.toHaveFocus()
    expect(handled).toHaveBeenCalledTimes(1)
  })

  it('focuses the master switch and says why when the key input is disabled', async () => {
    install({
      listSettings: vi.fn(async () => ({
        ok: true,
        data: entries.map((entry) =>
          entry.key === 'endpoint_enabled' ? { ...entry, value: false } : entry,
        ),
      })),
    })
    render(<SettingsView focusTarget="ai-key" onFocusTargetHandled={vi.fn()} />)

    const toggle = await screen.findByRole('checkbox', {
      name: 'AI calls (assistant and research)',
    })
    await waitFor(() => expect(toggle).toHaveFocus())
    expect(screen.getByLabelText(/^AI key/)).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent(
      'AI calls are off. Turn them on to add a key.',
    )
  })

  it('does not hijack focus on ordinary navigation to settings', async () => {
    install()
    const handled = vi.fn()
    render(<SettingsView onFocusTargetHandled={handled} />)

    const base = await screen.findByRole('textbox', { name: 'Base URL' })
    base.focus()
    expect(base).toHaveFocus()
    expect(screen.getByLabelText(/^AI key/)).not.toHaveFocus()
    expect(handled).not.toHaveBeenCalled()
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

  it('tests the saved connection through the model client and reports the time', async () => {
    const desk = install()
    render(<SettingsView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }))

    expect(await screen.findByText(/^Connected, checked \d{2}:\d{2}\.$/)).toBeInTheDocument()
    expect(desk.chatWithModel).toHaveBeenCalledWith({ prompt: 'Reply with OK.' })
  })

  it('shows the specific failure class instead of a success', async () => {
    install({
      chatWithModel: vi.fn(async () => ({
        ok: false,
        error: {
          code: 'MODEL_UNAUTHORIZED',
          message: 'The AI provider rejected the API key (HTTP 401); check the key.',
        },
      })),
    })
    render(<SettingsView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('rejected the API key (HTTP 401)')
    expect(alert).toHaveAttribute('data-error-code', 'MODEL_UNAUTHORIZED')
    expect(screen.queryByText(/^Connected/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeEnabled()
  })

  it('does not test while a key draft is unsaved', async () => {
    install()
    render(<SettingsView />)

    fireEvent.change(await screen.findByLabelText(/^AI key/), { target: { value: 'sk-draft' } })

    expect(screen.getByRole('button', { name: 'Test connection' })).toBeDisabled()
    expect(screen.getByText('Save the AI key before testing.')).toBeInTheDocument()
  })

  it('reports a bridge failure from the connection test', async () => {
    install({
      chatWithModel: vi.fn(async () => {
        throw new Error('bridge gone')
      }),
    })
    render(<SettingsView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The main process did not respond. Try again.',
    )
  })

  it('passes the attributed field through to the endpoint control', async () => {
    install({
      chatWithModel: vi.fn(async () => ({
        ok: false,
        error: {
          code: 'MODEL_INVALID_RESPONSE',
          message: 'The base URL is likely not the API base.',
          field: 'base-url',
        },
      })),
    })
    render(<SettingsView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }))

    const alert = await screen.findByRole('alert')
    expect(screen.getByRole('textbox', { name: 'Base URL' })).toHaveAttribute(
      'aria-describedby',
      alert.id,
    )
  })

  it('renders an Appearance card that switches themes and persists the selection', async () => {
    install()
    render(<SettingsView />)

    const appearance = await screen.findByRole('region', { name: 'Appearance' })
    const momentuum = within(appearance).getByRole('radio', { name: /Momentuum blue/ })

    fireEvent.click(momentuum)

    expect(momentuum).toHaveAttribute('aria-checked', 'true')
    expect(document.documentElement.dataset.theme).toBe('momentuum')
    expect(localStorage.getItem(THEME_KEY)).toBe('momentuum')
  })

  it('reports a real save with its destination and event count', async () => {
    const exportOnboardingLog = vi.fn(async () => ({
      ok: true,
      data: { saved: true, path: 'C:/exports/onboarding-events.json', count: 3 },
    }))
    install({ exportOnboardingLog })
    render(<SettingsView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Export onboarding log' }))

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Saved 3 onboarding events to C:/exports/onboarding-events.json.',
    )
    expect(exportOnboardingLog).toHaveBeenCalledTimes(1)
  })

  it('reports a cancelled save as a cancel, not a success', async () => {
    install({
      exportOnboardingLog: vi.fn(async () => ({ ok: true, data: { saved: false, count: 0 } })),
    })
    render(<SettingsView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Export onboarding log' }))

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Export cancelled. Nothing was written.',
    )
    expect(screen.queryByText(/^Saved /)).not.toBeInTheDocument()
  })

  it('keeps a long destination path inside the card', async () => {
    const longPath = `C:/exports/${'a'.repeat(180)}/onboarding-events.json`
    install({
      exportOnboardingLog: vi.fn(async () => ({
        ok: true,
        data: { saved: true, path: longPath, count: 1 },
      })),
    })
    render(<SettingsView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Export onboarding log' }))

    const status = await screen.findByRole('status')
    expect(status).toHaveTextContent(longPath)
    expect(status).toHaveClass('break-words')
    expect(status).toHaveClass('[overflow-wrap:anywhere]')
  })

  it('swaps text in one stable status region across exports', async () => {
    const exportOnboardingLog = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        data: { saved: true, path: 'C:/exports/first.json', count: 1 },
      })
      .mockResolvedValueOnce({ ok: true, data: { saved: false, count: 1 } })
    install({ exportOnboardingLog })
    render(<SettingsView />)
    const button = await screen.findByRole('button', { name: 'Export onboarding log' })

    fireEvent.click(button)
    const status = await screen.findByRole('status')
    await waitFor(() => expect(status).toHaveTextContent('Saved 1 onboarding event to'))

    fireEvent.click(button)
    await waitFor(() => expect(status).toHaveTextContent('Export cancelled. Nothing was written.'))
    expect(screen.getByRole('status')).toBe(status)
  })

  it('keeps focus on the export button while the save is in flight', async () => {
    let release!: (value: {
      ok: true
      data: { saved: boolean; path: string; count: number }
    }) => void
    const pending = new Promise<{
      ok: true
      data: { saved: boolean; path: string; count: number }
    }>((resolve) => {
      release = resolve
    })
    install({ exportOnboardingLog: vi.fn(() => pending) })
    render(<SettingsView />)
    const button = await screen.findByRole('button', { name: 'Export onboarding log' })
    button.focus()

    fireEvent.click(button)

    expect(button).toBeEnabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).toHaveFocus()
    await act(async () => {
      release({ ok: true, data: { saved: true, path: 'C:/exports/x.json', count: 1 } })
    })
    await waitFor(() => expect(button).not.toHaveAttribute('aria-busy'))
    expect(button).toHaveFocus()
  })

  it('shows a typed error when the onboarding export is refused', async () => {
    install({
      exportOnboardingLog: vi.fn(async () => ({
        ok: false,
        error: { code: 'ONBOARDING_UNAVAILABLE', message: 'The onboarding log is unavailable.' },
      })),
    })
    render(<SettingsView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Export onboarding log' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The onboarding log is unavailable.')
    expect(alert).toHaveAttribute('data-error-code', 'ONBOARDING_UNAVAILABLE')
  })

  it('names a bridge failure instead of claiming the log was exported', async () => {
    install({
      exportOnboardingLog: vi.fn(async () => {
        throw new Error('bridge gone')
      }),
    })
    render(<SettingsView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Export onboarding log' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The onboarding log could not be exported. Try again.')
    expect(alert).toHaveAttribute('data-error-code', 'INTERNAL')
    expect(screen.queryByText(/^Saved /)).not.toBeInTheDocument()
  })

  it('logs out from the local profile section', async () => {
    install()
    const onLogout = vi.fn(async () => null)
    render(<SettingsView onLogout={onLogout} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Log out' }))
    await waitFor(() => expect(onLogout).toHaveBeenCalledOnce())
  })

  it('keeps the logout button usable and shows the error when logout fails', async () => {
    install()
    const onLogout = vi.fn(async () => ({
      code: 'INTERNAL' as const,
      message: 'The main process did not respond.',
    }))
    render(<SettingsView onLogout={onLogout} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Log out' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The main process did not respond.')
    expect(alert).toHaveAttribute('data-error-code', 'INTERNAL')
    expect(screen.getByRole('button', { name: 'Log out' })).toBeEnabled()
  })
})
