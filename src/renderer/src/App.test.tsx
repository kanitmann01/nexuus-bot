import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AiReadinessResult,
  AppGetVersionResult,
  AppInfo,
  BriefIpcResult,
  InboxListResult,
  PluginListIpcResult,
  SettingEntry,
  WorkViewIpcResult,
} from '../../shared/ipc-contract'
import type { StudioGetResult, StudioPlugin, StudioPublication } from '../../shared/studio'
import { App } from './App'
import { notifyReadinessChanged } from './readiness-refresh'
import { resetStudioDrafts } from './studio-shared'
import { THEME_KEY } from './theme'

const appInfo: AppInfo = {
  version: '1.2.3',
  electron: '45.6.1',
  chrome: '140.0.0.0',
  node: '24.0.0',
  platform: 'win32',
}

const getVersion = vi.fn(async (): Promise<AppGetVersionResult> => ({ ok: true, data: appInfo }))
const listInbox = vi.fn(async (): Promise<InboxListResult> => ({ ok: true, data: [] }))
const listPlugins = vi.fn(async (): Promise<PluginListIpcResult> => ({ ok: true, data: [] }))
const emptyBrief: BriefIpcResult = {
  ok: true,
  data: {
    generatedAt: 1_772_611_200_000,
    workbook: { status: 'no-baseline' },
    inbox: { unreadCount: 0, items: [] },
  },
}
const getBrief = vi.fn(async (): Promise<BriefIpcResult> => emptyBrief)
const settingsEntries: SettingEntry[] = [
  { key: 'endpoint_enabled', kind: 'boolean', value: true },
  { key: 'llm_base', kind: 'text', value: '' },
  { key: 'llm_model', kind: 'text', value: '' },
  { key: 'llm_key', kind: 'secret', value: null, hasValue: false },
]
const listSettings = vi.fn(async () => ({ ok: true as const, data: settingsEntries }))
const getWorkView = vi.fn<() => Promise<WorkViewIpcResult>>()
const getAiReadiness = vi.fn<() => Promise<AiReadinessResult>>()
const startAsk = vi.fn(async () => ({
  ok: false as const,
  error: {
    code: 'MODEL_NOT_CONFIGURED' as const,
    message: 'No AI key is saved. Add one to start asking.',
  },
}))
const onAskEvent = vi.fn(() => () => {})

const studioPlugin: StudioPlugin = {
  id: 'my-plugin',
  name: 'My plugin',
  version: '0.1.0',
  summary: 'A plugin for the desk.',
  category: 'reference',
  tags: ['desk'],
  icon: 'plugin',
  license: 'MIT',
  manifest: { schemaVersion: 2 },
  widgetUi: { elements: [] },
  sample: { total: 1 },
  revision: 3,
  createdAt: 1,
  updatedAt: 1,
}

const studioPublication: StudioPublication = {
  pendingId: 'pub-1',
  submission: studioPlugin,
  status: 'pending-review',
  changelog: 'First review.',
  validation: { ok: true, failures: [] },
  licenseGrant: true,
  revision: 1,
  createdAt: 1,
  decidedAt: null,
  decisionReason: null,
}

beforeEach(() => {
  resetStudioDrafts()
  localStorage.clear()
  delete document.documentElement.dataset.theme
  getVersion.mockReset()
  getVersion.mockResolvedValue({ ok: true, data: appInfo })
  listInbox.mockReset()
  listInbox.mockResolvedValue({ ok: true, data: [] })
  listPlugins.mockReset()
  listPlugins.mockResolvedValue({ ok: true, data: [] })
  getBrief.mockReset()
  getBrief.mockResolvedValue(emptyBrief)
  listSettings.mockClear()
  listSettings.mockResolvedValue({ ok: true, data: settingsEntries })
  getAiReadiness.mockReset()
  getAiReadiness.mockResolvedValue({ ok: true, data: { status: 'no-endpoint' } })
  getWorkView.mockReset()
  getWorkView.mockResolvedValue({
    ok: true,
    data: {
      generatedAt: 1,
      note: 'Nothing is waiting.',
      sources: [
        { id: 'workbook', status: 'quiet', count: 0, note: 'No workbook changes.' },
        { id: 'calendar', status: 'quiet', count: 0, note: 'No calendar events.' },
        { id: 'mail', status: 'quiet', count: 0, note: 'No unread messages.' },
      ],
      items: [],
    },
  })
  startAsk.mockClear()
  onAskEvent.mockClear()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      getVersion,
      listInbox,
      listPlugins,
      getBrief,
      listSettings,
      startAsk,
      onAskEvent,
      getWorkView,
      getAiReadiness,
      // The mock is meant to stand in for the full desk bridge, so it answers
      // the reads the setup strip makes. Arrival not completed keeps the
      // strip hidden in these shell tests, as before.
      getArrivalState: vi.fn(async () => ({ ok: true as const, data: { completed: false } })),
      getMailState: vi.fn(async () => ({
        ok: true as const,
        data: {
          status: {
            state: 'unconfigured' as const,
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
          selfAddress: '',
          observedOutbound: false,
        },
      })),
      listMemories: vi.fn(async () => ({ ok: true as const, data: [] })),
      correctMemory: vi.fn(),
      forgetMemory: vi.fn(),
      getCalendar: vi.fn(async () => ({
        ok: true as const,
        data: { connected: false, path: null, events: [], generatedAt: null, sourceKind: null },
      })),
      pickCalendarFile: vi.fn(async () => ({
        ok: true as const,
        data: { changed: false },
      })),
      disconnectCalendar: vi.fn(async () => ({
        ok: true as const,
        data: { connected: false, path: null, events: [], generatedAt: null, sourceKind: null },
      })),
      listLedger: vi.fn(async () => ({ ok: true as const, data: [] })),
      listActivity: vi.fn(async () => ({
        ok: true as const,
        data: { rows: [], total: 0, routineHidden: 0, counts: [] },
      })),
      exportActivity: vi.fn(async () => ({ ok: true as const, data: { saved: false, count: 0 } })),
      listStudioPlugins: vi.fn(async () => ({ ok: true as const, data: { plugins: [] } })),
      listStudioPublications: vi.fn(async () => ({
        ok: true as const,
        data: { publications: [] },
      })),
      updateStudioPlugin: vi.fn(),
      createStudioPlugin: vi.fn(),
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

  const readinessPill = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-readiness]')

  it('says Ready only when the AI connection and the sources are ready', async () => {
    getAiReadiness.mockResolvedValueOnce({ ok: true, data: { status: 'ready' } })
    render(<App />)

    await waitFor(() => expect(readinessPill()).toHaveAttribute('data-readiness', 'ready'))
    expect(readinessPill()).toHaveTextContent('Ready')
  })

  // Pins the product rule: a source that was never set up is not a degradation.
  it('reaches Ready on a default profile with no source configured', async () => {
    getAiReadiness.mockResolvedValueOnce({ ok: true, data: { status: 'ready' } })
    getWorkView.mockResolvedValue({
      ok: true,
      data: {
        generatedAt: 1,
        note: 'No calendar is connected.',
        sources: [
          { id: 'workbook', status: 'quiet', count: 0, note: 'No workbook changes.' },
          {
            id: 'calendar',
            status: 'unavailable',
            count: 0,
            note: 'No calendar is connected.',
            configured: false,
          },
          { id: 'mail', status: 'quiet', count: 0, note: 'No unread messages.' },
        ],
        items: [],
      },
    })
    render(<App />)

    await waitFor(() => expect(readinessPill()).toHaveAttribute('data-readiness', 'ready'))
  })

  it('does not claim Ready when the AI connection is missing', async () => {
    render(<App />)

    await waitFor(() => expect(readinessPill()).toHaveAttribute('data-readiness', 'partial'))
    expect(readinessPill()).not.toHaveTextContent('Ready')
  })

  it('does not claim Ready when a configured source is unavailable', async () => {
    getAiReadiness.mockResolvedValueOnce({ ok: true, data: { status: 'ready' } })
    getWorkView.mockResolvedValue({
      ok: true,
      data: {
        generatedAt: 1,
        note: 'The calendar is not available.',
        sources: [
          { id: 'workbook', status: 'quiet', count: 0, note: 'No workbook changes.' },
          {
            id: 'calendar',
            status: 'unavailable',
            count: 0,
            note: 'The calendar file was not found.',
            configured: true,
          },
          { id: 'mail', status: 'quiet', count: 0, note: 'No unread messages.' },
        ],
        items: [],
      },
    })
    render(<App />)

    await waitFor(() => expect(readinessPill()).toHaveAttribute('data-readiness', 'partial'))
    expect(readinessPill()).not.toHaveTextContent('Ready')
  })

  it('updates the mounted Desk card when the header recognizes a repaired workbook', async () => {
    let repaired = false
    getAiReadiness.mockResolvedValue({ ok: true, data: { status: 'ready' } })
    getWorkView.mockImplementation(async () => ({
      ok: true,
      data: {
        generatedAt: repaired ? 2 : 1,
        note: repaired ? 'The workbook is available.' : 'The workbook is unavailable.',
        sources: [
          {
            id: 'workbook',
            status: repaired ? 'quiet' : 'unavailable',
            count: 0,
            note: repaired ? 'No workbook changes.' : 'Workbook unavailable.',
            configured: true,
          },
        ],
        items: [],
      },
    }))
    render(<App />)
    const combined = await screen.findByRole('region', { name: 'Combined view' })
    const workbook = combined.querySelector('[data-source="workbook"]')
    await waitFor(() => expect(readinessPill()).toHaveAttribute('data-readiness', 'partial'))
    expect(workbook).toHaveAttribute('data-source-status', 'unavailable')

    repaired = true
    await act(async () => notifyReadinessChanged())
    await waitFor(() => expect(readinessPill()).toHaveAttribute('data-readiness', 'ready'))
    expect(workbook).toHaveAttribute('data-source-status', 'quiet')
  })

  it('renders the opening brief on the desk instead of the generic card', async () => {
    render(<App />)

    const brief = await screen.findByRole('region', { name: 'Opening brief' })
    await waitFor(() => expect(brief).toHaveAttribute('data-brief-state', 'no-baseline'))
    expect(screen.queryByText(/Desk is yours to shape/)).not.toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(getBrief).toHaveBeenCalledTimes(1)
  })

  // Pins: Ask slipping below the setup sections again, away from the top of the desk.
  it('places Ask directly beneath the opening brief on the desk', async () => {
    render(<App />)

    const brief = await screen.findByRole('region', { name: 'Opening brief' })
    const conversation = screen.getByRole('region', { name: 'Conversation' })

    expect(brief.nextElementSibling).toBe(conversation)
  })

  // Pins: an empty plugin list rendering as Desk setup noise, and a real action being hidden.
  it('shows plugin actions only when an enabled plugin exists', async () => {
    const first = render(<App />)

    await screen.findByRole('region', { name: 'Opening brief' })
    await waitFor(() => expect(listPlugins).toHaveBeenCalled())
    expect(screen.queryByText('No plugin actions are enabled.')).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Plugin actions' })).not.toBeInTheDocument()
    first.unmount()

    listPlugins.mockResolvedValueOnce({
      ok: true,
      data: [
        {
          id: 'demo-widget',
          name: 'Demo widget',
          version: '1.0.0',
          publisher: 'Nexuus',
          category: 'Demo',
          enabled: true,
          eligible: true,
          reasons: [],
        },
      ],
    })
    render(<App />)

    const actions = await screen.findByRole('region', { name: 'Plugin actions' })
    expect(within(actions).getByRole('button', { name: 'Run Demo widget' })).toBeInTheDocument()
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

  it('switches the content area when a rail item is chosen', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Memory' }))

    expect(screen.getByRole('heading', { level: 1, name: 'Memory' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Memory' })).toHaveAttribute('aria-current', 'page')
    expect(await screen.findByText('Memory is not available yet')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Calendar' }))
    expect(await screen.findByText('No calendar connected')).toBeInTheDocument()
    expect(screen.queryByText(/yours to shape|desk shell/)).not.toBeInTheDocument()
  })

  it('keeps one assistant identity while Agents offers a bounded local tool', async () => {
    render(<App />)

    for (const [view, settled] of [
      ['Inbox', /The inbox is empty/],
      ['Calendar', 'No calendar connected'],
      ['Agents', 'Open Presentation Builder'],
      ['Memory', 'Memory is not available yet'],
      ['Activity', 'No activity has been recorded yet.'],
      ['Studio', /Nothing is authored here yet/],
    ] as const) {
      fireEvent.click(screen.getByRole('button', { name: view }))
      await screen.findByText(settled)
      expect(document.querySelectorAll('[data-face-slot="rail"]')).toHaveLength(1)
      expect(screen.queryByRole('combobox', { name: /agent/i })).toBeNull()
      expect(screen.queryByRole('button', { name: /team|persona/i })).toBeNull()
    }
  })

  it('renders the inbox store when the inbox rail item is chosen', async () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Inbox' }))

    expect(await screen.findByText(/The inbox is empty/)).toBeInTheDocument()
    expect(listInbox).toHaveBeenCalledTimes(1)
  })

  it('routes Agents review actions to existing screens with keyboard focus on arrival', async () => {
    render(<App />)
    const agents = screen.getByRole('button', { name: 'Agents' })
    fireEvent.click(agents)
    fireEvent.click(screen.getByRole('button', { name: 'Open Calendar' }))
    expect(await screen.findByText('No calendar connected')).toBeVisible()
    expect(screen.getByRole('heading', { level: 1, name: 'Calendar' })).toHaveFocus()
    fireEvent.click(agents)
    fireEvent.click(screen.getByRole('button', { name: 'Open Inbox' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Inbox' })).toHaveFocus()
    expect(await screen.findByText(/The inbox is empty/)).toBeVisible()
  })

  it('opens PDF export receipts from the Builder roster and resets on the normal Activity route', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Agents' }))
    fireEvent.click(screen.getByRole('button', { name: 'View PDF export activity' }))
    expect(await screen.findByText('No PDF export activity yet.')).toBeVisible()
    expect(screen.getByRole('heading', { level: 1, name: 'Activity' })).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Agents' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Agents' })).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
    expect(await screen.findByText('No activity has been recorded yet.')).toBeVisible()
    expect(screen.queryByText('Presentation PDF exports')).toBeNull()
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

  it('opens Settings with focus in the AI key field when Add AI key is clicked', async () => {
    render(<App />)
    fireEvent.change(screen.getByLabelText('Ask a question'), {
      target: { value: 'What is next?' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))

    fireEvent.click(await screen.findByRole('button', { name: 'Add AI key' }))

    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
    const key = await screen.findByLabelText(/^AI key/)
    await waitFor(() => expect(key).toHaveFocus())
    expect(screen.getByRole('textbox', { name: 'Base URL' })).not.toHaveFocus()
  })

  it('does not move focus when Settings is opened from the rail after a request was abandoned', async () => {
    let resolveSettings: ((value: { ok: true; data: SettingEntry[] }) => void) | undefined
    listSettings.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSettings = resolve
        }),
    )
    render(<App />)
    fireEvent.change(screen.getByLabelText('Ask a question'), {
      target: { value: 'What is next?' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add AI key' }))
    expect(await screen.findByText('Loading settings…')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Inbox' }))
    await act(async () => resolveSettings?.({ ok: true, data: settingsEntries }))
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))

    const key = await screen.findByLabelText(/^AI key/)
    expect(key).not.toHaveFocus()
  })

  it('shows the version reported by the main process in the footer', async () => {
    render(<App />)

    expect(await screen.findByText('Version 1.2.3')).toBeInTheDocument()
    expect(getVersion).toHaveBeenCalledTimes(1)
  })

  // Pins: a Studio draft left after a rail switch no longer guarding the window.
  it('guards the window for a Studio draft left after a rail switch', async () => {
    resetStudioDrafts()
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Studio' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Start a plugin' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Left behind' } })
    fireEvent.click(screen.getByRole('button', { name: 'Inbox' }))

    const event = new Event('beforeunload', { cancelable: true })
    expect(window.dispatchEvent(event)).toBe(false)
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

  it('syncs theme changes between the rail switcher and Settings Appearance', async () => {
    render(<App />)

    const rail = document.querySelector('aside') as HTMLElement
    const railGroup = within(rail).getByRole('radiogroup', { name: 'Theme' })
    const railMomentuum = within(railGroup).getByRole('radio', { name: 'Momentuum blue theme' })

    fireEvent.click(railMomentuum)

    expect(document.documentElement.dataset.theme).toBe('momentuum')
    expect(localStorage.getItem(THEME_KEY)).toBe('momentuum')
    expect(railMomentuum).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const appearance = await screen.findByRole('region', { name: 'Appearance' })
    expect(within(appearance).getByRole('radio', { name: /Momentuum blue/ })).toHaveAttribute(
      'aria-checked',
      'true',
    )

    fireEvent.click(within(appearance).getByRole('radio', { name: /Coforge/ }))
    expect(within(railGroup).getByRole('radio', { name: 'Coforge theme' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    expect(document.documentElement.dataset.theme).toBe('coforge')
    expect(localStorage.getItem(THEME_KEY)).toBe('coforge')
  })
})

describe('ask shortcut (Ctrl+K / Cmd+K)', () => {
  const VIEWS = [
    'Desk',
    'Inbox',
    'Calendar',
    'Agents',
    'Memory',
    'Activity',
    'Studio',
    'Settings',
  ] as const
  const dialog = () => screen.queryByRole('dialog', { name: 'Ask conversation' })
  const setPlatform = (platform: string): (() => void) => {
    const original = navigator.platform
    Object.defineProperty(navigator, 'platform', { configurable: true, value: platform })
    return () =>
      Object.defineProperty(navigator, 'platform', { configurable: true, value: original })
  }

  it.each(VIEWS)('opens the shared conversation from %s and closes it on Escape', (view) => {
    render(<App />)
    if (view !== 'Desk') fireEvent.click(screen.getByRole('button', { name: view }))

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })

    const open = dialog()
    expect(open).not.toBeNull()
    expect(within(open as HTMLElement).getByRole('textbox', { name: /ask/i })).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(dialog()).toBeNull()
  })

  it('uses Ctrl on Windows/Linux and ignores Win+K', () => {
    render(<App />)

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    expect(dialog()).toBeNull()

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(dialog()).not.toBeNull()
  })

  it('uses Cmd on macOS and does not swallow Ctrl+K there', () => {
    const restore = setPlatform('MacIntel')
    try {
      render(<App />)

      fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
      expect(dialog()).toBeNull()

      fireEvent.keyDown(window, { key: 'k', metaKey: true })
      expect(dialog()).not.toBeNull()
    } finally {
      restore()
    }
  })

  it.each<[string, KeyboardEventInit]>([
    ['plain k', { key: 'k' }],
    ['Ctrl+Shift+K', { key: 'k', ctrlKey: true, shiftKey: true }],
    ['Ctrl+Alt+K', { key: 'k', ctrlKey: true, altKey: true }],
  ])('does not open on %s', (_name, init) => {
    render(<App />)

    fireEvent.keyDown(window, init)

    expect(dialog()).toBeNull()
  })

  it('leaves Escape alone when the drawer is closed', () => {
    render(<App />)
    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })

    window.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(false)
  })

  it('focuses the question input and selects its text every time the shortcut opens', () => {
    render(<App />)
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const input = within(dialog() as HTMLElement).getByRole('textbox', {
      name: /ask/i,
    }) as HTMLInputElement
    expect(input).toHaveFocus()

    fireEvent.change(input, { target: { value: 'draft question' } })
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })

    expect(input).toHaveFocus()
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'draft question'.length])
  })

  it('keeps the draft when Escape closes the drawer', () => {
    render(<App />)
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const input = within(dialog() as HTMLElement).getByRole('textbox', { name: /ask/i })
    fireEvent.change(input, { target: { value: 'half written' } })

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(dialog()).toBeNull()

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(within(dialog() as HTMLElement).getByRole('textbox', { name: /ask/i })).toHaveValue(
      'half written',
    )
  })

  it('keeps the header and Close button outside the scrolling history', () => {
    render(<App />)
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const open = dialog() as HTMLElement
    const scroll = open.querySelector('[data-ask-scroll]')

    expect(scroll).not.toBeNull()
    expect(scroll).not.toContainElement(
      within(open).getByRole('heading', { name: 'Ask Nexuus Bot' }),
    )
    expect(scroll).not.toContainElement(within(open).getByRole('button', { name: 'Close' }))
    expect(within(scroll as HTMLElement).getByRole('textbox', { name: /ask/i })).toBeInTheDocument()
  })

  it('keeps one conversation when the shortcut opens over the Desk', () => {
    render(<App />)
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    // The Desk Ask unmounts while the drawer is open: one conversation, one live control set.
    expect(screen.getAllByRole('textbox', { name: /ask/i })).toHaveLength(1)
    const input = within(dialog() as HTMLElement).getByRole('textbox', { name: /ask/i })
    fireEvent.change(input, { target: { value: 'Desk shared question' } })
    fireEvent.submit(input.closest('form') as HTMLFormElement)

    fireEvent.keyDown(window, { key: 'Escape' })

    const desk = screen.getByRole('region', { name: 'Conversation' })
    expect(within(desk).getAllByText('Desk shared question')).toHaveLength(1)
  })

  it('keeps one conversation across the shortcut, Escape and the Desk Ask', () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Inbox' }))
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const input = within(dialog() as HTMLElement).getByRole('textbox', { name: /ask/i })
    fireEvent.change(input, { target: { value: 'Shared question' } })
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    expect(startAsk).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(within(dialog() as HTMLElement).getByText('Shared question')).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Desk' }))
    const desk = screen.getByRole('region', { name: 'Conversation' })
    expect(within(desk).getAllByText('Shared question')).toHaveLength(1)
  })

  it('uses the modal face slot while open and restores the rail on close', () => {
    render(<App />)
    expect(document.querySelector('[data-face-slot="rail"]')).not.toBeNull()

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(dialog()?.querySelector('[data-face-slot="modal"]')).not.toBeNull()
    expect(document.querySelector('[data-face-slot="rail"]')).toBeNull()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(document.querySelector('[data-face-slot="modal"]')).toBeNull()
    expect(document.querySelector('[data-face-slot="rail"]')).not.toBeNull()
  })

  it('makes the background inert while open and returns focus to the opener on close', () => {
    render(<App />)
    const inbox = screen.getByRole('button', { name: 'Inbox' })
    inbox.focus()

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(within(dialog() as HTMLElement).getByRole('textbox', { name: /ask/i })).toHaveFocus()
    expect(document.querySelector('aside')).toHaveAttribute('inert')
    expect(document.querySelector('main')).toHaveAttribute('inert')

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(inbox).toHaveFocus()
    expect(document.querySelector('aside')).not.toHaveAttribute('inert')
    expect(document.querySelector('main')).not.toHaveAttribute('inert')
  })
})

describe('Studio unload guard and write lock', () => {
  const unload = (): boolean =>
    window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  const openNewPlugin = async (): Promise<void> => {
    fireEvent.click(screen.getByRole('button', { name: 'Studio' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Start a plugin' }))
  }
  const fillNewPlugin = (): void => {
    for (const [label, value] of [
      ['Id', 'my-plugin'],
      ['Name', 'My plugin'],
      ['Category', 'reference'],
      ['Icon', 'plugin'],
    ] as const) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } })
    }
  }
  const rail = (name: string): HTMLElement => screen.getByRole('button', { name })

  // Pins: a window closing over a live editor with unsaved work, unguarded.
  it('guards the window while the editor is open with unsaved work', async () => {
    render(<App />)
    await openNewPlugin()
    expect(unload()).toBe(true)

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Draft' } })

    expect(unload()).toBe(false)
  })

  // Pins: a clean editor prompting for a close it has nothing to lose on.
  it('does not guard the window for a clean editor', async () => {
    render(<App />)
    await openNewPlugin()
    expect(unload()).toBe(true)
  })

  // Pins: a typed refusal reason not being covered by the shell guard.
  it('guards the window for a typed refusal reason', async () => {
    vi.mocked(window.desk.listStudioPublications).mockResolvedValueOnce({
      ok: true,
      data: { publications: [studioPublication] },
    })
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Studio' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Refuse publication' }))
    fireEvent.change(screen.getByLabelText('Reason for refusing'), {
      target: { value: 'Not ready.' },
    })

    expect(unload()).toBe(false)
  })

  // Pins: the editor adding its own listener beside the shell's (a double prompt).
  it('registers exactly one beforeunload listener', async () => {
    const add = vi.spyOn(window, 'addEventListener')
    render(<App />)
    await openNewPlugin()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Draft' } })

    expect(add.mock.calls.filter(([type]) => type === 'beforeunload')).toHaveLength(1)
    add.mockRestore()
  })

  // Pins: the real rail staying live during a save, on success and on failure.
  it('holds the real rail during a save and releases it after success and failure', async () => {
    const create = vi.mocked(window.desk.createStudioPlugin)
    const update = vi.mocked(window.desk.updateStudioPlugin)
    let settle: ((value: StudioGetResult) => void) | undefined
    const pending = (): Promise<StudioGetResult> =>
      new Promise((resolve) => {
        settle = resolve
      })
    create.mockImplementationOnce(pending)
    render(<App />)
    await openNewPlugin()
    fillNewPlugin()

    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))
    expect(rail('Desk')).toBeDisabled()
    await act(async () => settle?.({ ok: true, data: { plugin: studioPlugin } }))
    expect(rail('Desk')).toBeEnabled()
    // A saved, clean editor has nothing to lose, so it does not prompt.
    expect(unload()).toBe(true)

    update.mockImplementationOnce(pending)
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))
    expect(rail('Desk')).toBeDisabled()
    await act(async () =>
      settle?.({ ok: false, error: { code: 'INTERNAL', message: 'The write failed.' } }),
    )
    expect(rail('Desk')).toBeEnabled()
  })

  // Pins: the Ask drawer's Add AI key routing around the lock and unmounting Studio mid-save.
  it('does not let Add AI key leave Studio during a save', async () => {
    const create = vi.mocked(window.desk.createStudioPlugin)
    let settle: ((value: StudioGetResult) => void) | undefined
    create.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve
        }),
    )
    render(<App />)
    await openNewPlugin()
    fillNewPlugin()
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const dialog = screen.getByRole('dialog', { name: 'Ask conversation' })
    fireEvent.change(within(dialog).getByRole('textbox', { name: /ask/i }), {
      target: { value: 'What next?' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ask' }))
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Add AI key' }))

    expect(screen.getByRole('heading', { level: 1, name: 'Studio' })).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Ask conversation' })).toBeInTheDocument()

    await act(async () =>
      settle?.({ ok: false, error: { code: 'INTERNAL', message: 'The write failed.' } }),
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add AI key' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
  })
})

// A meeting link is a one-time focus request, not a Calendar search by title or UID.
it('opens the exact Desk meeting from either source and clears focus on manual navigation', async () => {
  const meeting = { uid: 'event:a:1', startsAt: Date.now() + 600_000, summary: 'Blue review' }
  const earlier = { ...meeting, startsAt: meeting.startsAt - 300_000, summary: 'Earlier review' }
  const dates = [earlier, meeting]
  getBrief.mockResolvedValue({
    ok: true,
    data: {
      generatedAt: 2,
      workbook: { status: 'no-baseline' },
      inbox: { unreadCount: 0, items: [] },
      commitment: {
        meetingUid: meeting.uid,
        meetingStartsAt: meeting.startsAt,
        meetingSummary: meeting.summary,
        tracked: true,
        openItems: [],
        ownerOpenCount: 0,
      },
    },
  })
  Object.assign(window.desk, {
    getCalendar: vi.fn(async () => ({
      ok: true,
      data: {
        connected: true,
        path: 'example.ics',
        generatedAt: null,
        sourceKind: 'ics',
        events: dates.map((event) => ({
          ...event,
          endsAt: null,
          location: null,
          allDay: false,
          attendees: 0,
          attendeeNames: [],
          conflict: false,
          prep: [],
        })),
      },
    })),
  })
  getWorkView.mockResolvedValue({
    ok: true,
    data: {
      generatedAt: 1,
      note: 'Two meetings.',
      sources: [{ id: 'calendar', status: 'ready', count: 2, note: 'Today' }],
      items: dates.map((event) => ({
        source: 'calendar' as const,
        title: event.summary,
        key: `calendar:${event.uid}`,
        detail: '',
        at: event.startsAt,
        endsAt: null,
        allDay: false,
      })),
    },
  })
  render(<App />)
  const rail = within(screen.getByRole('navigation', { name: 'Desk navigation' }))
  for (const name of ['View tracked meeting in Calendar', 'View event: Blue review']) {
    fireEvent.click(await screen.findByRole('button', { name }))
    expect(await screen.findByRole('article', { name: meeting.summary })).toHaveFocus()
    expect(screen.getByRole('article', { name: earlier.summary })).not.toHaveFocus()
    expect(screen.getByText('From Desk')).toBeVisible()
    fireEvent.click(rail.getByRole('button', { name: 'Desk' }))
  }
  fireEvent.click(rail.getByRole('button', { name: 'Calendar' }))
  await screen.findByRole('article', { name: meeting.summary })
  expect(screen.queryByText('From Desk')).not.toBeInTheDocument()
})

describe('Desk to Inbox', () => {
  const item = { id: 'mail-thread:blue [1]', title: 'Blue', source: 'blue [1]', receivedAt: 5 }
  const other = { ...item, id: 'different', body: 'Same title, different thread', read: false }

  beforeEach(() => {
    getBrief.mockResolvedValue({
      ok: true,
      data: {
        generatedAt: 2,
        workbook: { status: 'no-baseline' },
        inbox: { unreadCount: 1, items: [item] },
      },
    })
  })

  it('focuses the chosen ID without handling it and resets on ordinary navigation', async () => {
    listInbox.mockResolvedValue({
      ok: true,
      data: [other, { ...item, body: 'Original thread', read: false }],
    })
    const decide = vi.fn()
    Object.assign(window.desk, { markMailHandled: decide })
    render(<App />)
    const link = await screen.findByRole('button', { name: 'Open message: Blue' })
    expect(link).toHaveTextContent('Blue — mail')
    expect(link).not.toHaveTextContent(item.source)
    fireEvent.click(link)
    const target = await screen.findByRole('article', { name: 'Blue' })
    expect(target).toHaveFocus()
    expect(target).toHaveTextContent('Original thread')
    expect(target).toHaveTextContent('unread')
    expect(decide).not.toHaveBeenCalled()
    const rail = within(screen.getByRole('navigation', { name: 'Desk navigation' }))
    fireEvent.click(rail.getByRole('button', { name: 'Desk' }))
    fireEvent.click(rail.getByRole('button', { name: 'Inbox' }))
    await screen.findByText('Original thread')
    expect(screen.queryByText('From Desk')).not.toBeInTheDocument()
  })

  it.each([true, false])(
    'focuses a missing-item notice instead of guessing (empty=%s)',
    async (empty) => {
      listInbox.mockResolvedValue({ ok: true, data: empty ? [] : [other] })
      render(<App />)
      fireEvent.click(await screen.findByRole('button', { name: 'Open message: Blue' }))
      expect(await screen.findByText('That message is no longer in your inbox.')).toHaveFocus()
      expect(screen.queryByText('From Desk')).not.toBeInTheDocument()
    },
  )
})
