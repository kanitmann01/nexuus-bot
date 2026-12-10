import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { AskView } from './ask-view'
import { DeskView } from './desk-view'
import { EndpointView } from './endpoint-view'
import { InboxView } from './inbox-view'
import { SETTING_HINTS } from './settings-meta'
import { SettingsView } from './settings-view'
import { HintMark, HintTooltip, Tooltip } from './tooltip'
import { UpdatePanel } from './update-panel'

describe('HintMark', () => {
  it('renders a decorative 13x13 circle-i SVG in muted token colour', () => {
    const { container } = render(<HintMark className="ml-1" />)
    const svg = container.querySelector('svg')
    expect(svg).not.toBeNull()
    expect(svg).toHaveAttribute('aria-hidden', 'true')
    expect(svg).toHaveAttribute('focusable', 'false')
    expect(svg).toHaveAttribute('width', '13')
    expect(svg).toHaveAttribute('height', '13')
    expect(svg?.getAttribute('class')).toContain('text-[var(--muted)]')
    expect(svg?.getAttribute('class')).toContain('ml-1')
  })
})

describe('Tooltip', () => {
  it('sets native title fallback without changing the child button accessible name', () => {
    render(
      <Tooltip content="Messages and requests">
        <button type="button">Inbox</button>
      </Tooltip>,
    )

    const button = screen.getByRole('button', { name: 'Inbox' })
    expect(button).toHaveAttribute('title', 'Messages and requests')
    expect(button).not.toHaveAttribute('aria-describedby')
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('keeps an explicit child title and preserves existing aria-describedby', () => {
    render(
      <>
        <span id="field-error">Required</span>
        <Tooltip content="Helpful detail" side="bottom" align="end">
          <button type="button" title="Custom title" aria-describedby="field-error">
            Save
          </button>
        </Tooltip>
      </>,
    )

    const button = screen.getByRole('button', { name: 'Save' })
    expect(button).toHaveAttribute('title', 'Custom title')

    fireEvent.focus(button)
    const tip = screen.getByRole('tooltip')
    expect(tip).toHaveTextContent('Helpful detail')
    expect(tip.className).toContain('top-full')
    expect(tip.className).toContain('right-0')
    expect(button.getAttribute('aria-describedby')).toBe(`field-error ${tip.id}`)
  })

  it('shows on hover and hides on mouse leave with token-only styling', () => {
    render(
      <Tooltip content="What needs you now" side="right" className="flex">
        <button type="button">Desk</button>
      </Tooltip>,
    )

    const button = screen.getByRole('button', { name: 'Desk' })
    fireEvent.mouseEnter(button)

    const tip = screen.getByRole('tooltip')
    expect(tip).toHaveTextContent('What needs you now')
    expect(button).toHaveAttribute('aria-describedby', tip.id)
    expect(tip.className).toContain('bg-[var(--surface-3)]')
    expect(tip.className).toContain('border-[var(--rule-strong)]')
    expect(tip.className).toContain('text-[var(--text)]')
    expect(tip.className).toContain('rounded-[var(--r-control)]')
    expect(tip.className).toContain('duration-[var(--dur)]')
    expect(tip.className).toContain('motion-reduce:transition-none')
    expect(tip.className).toContain('left-full')
    expect(tip.className).not.toMatch(/shadow|gradient|#[0-9a-fA-F]{3,8}/)

    fireEvent.mouseLeave(button)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('shows on focus, ignores non-Escape keys, dismisses on Escape, and hides on blur', () => {
    render(
      <Tooltip content="Ask Nexuus (Ctrl+K / Cmd+K)">
        <button type="button">Ask</button>
      </Tooltip>,
    )

    const button = screen.getByRole('button', { name: 'Ask' })
    fireEvent.focus(button)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Ask Nexuus (Ctrl+K / Cmd+K)')

    fireEvent.keyDown(button, { key: 'Enter' })
    expect(screen.getByRole('tooltip')).toBeInTheDocument()

    fireEvent.keyDown(button, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()

    fireEvent.focus(button)
    expect(screen.getByRole('tooltip')).toBeInTheDocument()

    fireEvent.blur(button)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('does not open when content is empty', () => {
    render(
      <Tooltip content="">
        <button type="button">Empty</button>
      </Tooltip>,
    )

    const button = screen.getByRole('button', { name: 'Empty' })
    fireEvent.mouseEnter(button)
    fireEvent.focus(button)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    expect(button).not.toHaveAttribute('title')
  })

  it('shows only one tooltip at a time when focus and hover target different controls', () => {
    render(
      <>
        <Tooltip content="First hint">
          <button type="button">First</button>
        </Tooltip>
        <Tooltip content="Second hint">
          <button type="button">Second</button>
        </Tooltip>
      </>,
    )

    const first = screen.getByRole('button', { name: 'First' })
    const second = screen.getByRole('button', { name: 'Second' })

    fireEvent.focus(first)
    expect(screen.getAllByRole('tooltip')).toHaveLength(1)
    expect(screen.getByRole('tooltip')).toHaveTextContent('First hint')

    // Hovering a second control while the first stays focused replaces the open tooltip.
    fireEvent.mouseEnter(second)
    expect(screen.getAllByRole('tooltip')).toHaveLength(1)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Second hint')
    expect(first).not.toHaveAttribute('aria-describedby')
    expect(second).toHaveAttribute('aria-describedby', screen.getByRole('tooltip').id)

    // Focusing the first again replaces the hovered tooltip cleanly.
    fireEvent.focus(first)
    expect(screen.getAllByRole('tooltip')).toHaveLength(1)
    expect(screen.getByRole('tooltip')).toHaveTextContent('First hint')
  })

  it('suppresses native title while the custom tooltip is open and restores it on close', () => {
    render(
      <Tooltip content="Messages and requests">
        <button type="button">Inbox</button>
      </Tooltip>,
    )

    const button = screen.getByRole('button', { name: 'Inbox' })
    expect(button).toHaveAttribute('title', 'Messages and requests')

    fireEvent.mouseEnter(button)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Messages and requests')
    expect(button).not.toHaveAttribute('title')

    fireEvent.mouseLeave(button)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    expect(button).toHaveAttribute('title', 'Messages and requests')
  })

  it('clears the active tooltip when the active trigger unmounts', () => {
    const { rerender } = render(
      <Tooltip key="a" content="Temporary hint">
        <button type="button">Temp</button>
      </Tooltip>,
    )

    fireEvent.focus(screen.getByRole('button', { name: 'Temp' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent('Temporary hint')

    rerender(
      <Tooltip key="b" content="Remaining hint">
        <button type="button">Remaining</button>
      </Tooltip>,
    )
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })
})

describe('HintTooltip', () => {
  it('renders a keyboard-focusable HintMark trigger without a button role', () => {
    render(<HintTooltip label="Base URL" hint="Example hint" />)

    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    const trigger = screen.getByRole('img', { name: 'More information' })
    expect(trigger).toHaveAttribute('data-hint-for', 'Base URL')
    expect(trigger).toHaveAttribute('tabindex', '0')
    expect(trigger).toHaveAttribute('title', 'Example hint')

    fireEvent.focus(trigger)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Example hint')

    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })
})

describe('Tooltip wiring across surfaces', () => {
  it('wires rail nav tooltips in App with only one open at a time', async () => {
    Object.defineProperty(window, 'desk', {
      configurable: true,
      value: {
        getVersion: vi.fn(async () => ({
          ok: true,
          data: {
            version: '1.2.3',
            electron: '45.6.1',
            chrome: '140.0.0.0',
            node: '24.0.0',
            platform: 'win32',
          },
        })),
        getBrief: vi.fn(async () => ({
          ok: true,
          data: {
            generatedAt: 1_772_611_200_000,
            workbook: { status: 'no-baseline' },
            inbox: { unreadCount: 0, items: [] },
          },
        })),
        getWorkView: vi.fn(async () => ({
          ok: true,
          data: { generatedAt: 1, note: 'Nothing is waiting.', sources: [], items: [] },
        })),
        getAiReadiness: vi.fn(async () => ({ ok: true, data: { status: 'ready' } })),
        listInbox: vi.fn(async () => ({ ok: true, data: [] })),
        listPlugins: vi.fn(async () => ({ ok: true, data: [] })),
        onAskEvent: vi.fn(() => () => {}),
      },
    })

    render(<App />)
    await screen.findByRole('region', { name: 'Opening brief' })

    const inboxButton = screen.getByRole('button', { name: 'Inbox' })
    const settingsButton = screen.getByRole('button', { name: 'Settings' })
    fireEvent.focus(inboxButton)
    expect(screen.getAllByRole('tooltip')).toHaveLength(1)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Messages and requests')

    fireEvent.mouseEnter(settingsButton)
    expect(screen.getAllByRole('tooltip')).toHaveLength(1)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Endpoints, local data and models')

    fireEvent.keyDown(settingsButton, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('wires HintMark tooltips beside Settings, Endpoint, and UpdatePanel labels', async () => {
    Object.defineProperty(window, 'desk', {
      configurable: true,
      value: {
        listSettings: vi.fn(async () => ({
          ok: true,
          data: [
            { key: 'endpoint_enabled', kind: 'boolean', value: true },
            { key: 'llm_base', kind: 'text', value: '' },
            { key: 'llm_model', kind: 'text', value: '' },
            { key: 'llm_key', kind: 'secret', value: null, hasValue: false },
          ],
        })),
        getVersion: vi.fn(async () => ({
          ok: true,
          data: { version: '1.0.0', platform: 'win32' },
        })),
        getUpdateChannel: vi.fn(async () => ({ ok: true, data: { channel: 'alpha' } })),
        getUpdateState: vi.fn(async () => ({ ok: true, data: { status: 'idle', version: null } })),
        getUpdateFeed: vi.fn(async () => ({ ok: true, data: { configured: false, host: null } })),
      },
    })

    render(
      <>
        <SettingsView />
        <UpdatePanel dismissedUpdateVersion={null} onDismiss={vi.fn()} />
      </>,
    )

    expect(
      await screen.findByRole('checkbox', { name: 'AI calls (assistant and research)' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Provider' })).toBeInTheDocument()
    expect(screen.getByLabelText('Base URL')).toBeInTheDocument()
    expect(screen.getByLabelText('Model')).toBeInTheDocument()
    expect(screen.getByLabelText(/^AI key/)).toBeInTheDocument()
    expect(await screen.findByLabelText('Update channel')).toBeInTheDocument()

    const aiCallsHint = document.querySelector(
      '[data-hint-for="AI calls (assistant and research)"]',
    ) as HTMLElement
    fireEvent.focus(aiCallsHint)
    expect(screen.getByRole('tooltip')).toHaveTextContent(SETTING_HINTS.endpoint_enabled ?? '')
    fireEvent.blur(aiCallsHint)

    const baseHint = document.querySelector('[data-hint-for="Base URL"]') as HTMLElement
    fireEvent.mouseEnter(baseHint)
    expect(screen.getByRole('tooltip')).toHaveTextContent(SETTING_HINTS.llm_base ?? '')
    fireEvent.mouseLeave(baseHint)

    const channelHint = document.querySelector('[data-hint-for="Update channel"]') as HTMLElement
    fireEvent.focus(channelHint)
    expect(screen.getByRole('tooltip')).toHaveTextContent(SETTING_HINTS.update_channel ?? '')
  })

  it('wires HintMark tooltips in standalone EndpointView', () => {
    render(
      <EndpointView
        baseUrl=""
        model=""
        onSave={vi.fn(async () => null)}
        onTest={vi.fn(async () => ({ ok: true as const }))}
      />,
    )

    const providerHint = document.querySelector('[data-hint-for="Provider"]') as HTMLElement
    fireEvent.focus(providerHint)
    expect(screen.getByRole('tooltip')).toHaveTextContent(/preset provider/i)
    fireEvent.blur(providerHint)

    const modelHint = document.querySelector('[data-hint-for="Model"]') as HTMLElement
    fireEvent.mouseEnter(modelHint)
    expect(screen.getByRole('tooltip')).toHaveTextContent(SETTING_HINTS.llm_model ?? '')
  })

  it('wires Ask, Retry, Mark handled, and item/timestamp tooltips', async () => {
    Object.defineProperty(window, 'desk', {
      configurable: true,
      value: {
        startAsk: vi.fn(),
        cancelAsk: vi.fn(),
        onAskEvent: vi.fn(() => () => {}),
        getBrief: vi.fn(async () => ({
          ok: false,
          error: { code: 'INTERNAL', message: 'Temporarily unavailable.' },
        })),
        listInbox: vi.fn(async () => ({
          ok: true,
          data: [
            {
              id: 'mail-thread:North contract',
              title: 'North contract',
              body: 'Priya · 1 message',
              source: 'North contract',
              receivedAt: Date.parse('2026-11-11T12:00:00Z'),
              read: false,
            },
          ],
        })),
        markMailHandled: vi.fn(),
        onMailChanged: vi.fn(() => () => {}),
      },
    })

    render(
      <>
        <AskView />
        <DeskView />
        <InboxView />
      </>,
    )

    const askButton = screen.getByRole('button', { name: 'Ask' })
    fireEvent.mouseEnter(askButton)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Ask Nexuus (Ctrl+K / Cmd+K)')
    fireEvent.mouseLeave(askButton)

    const retryButton = await screen.findByRole('button', { name: 'Retry' })
    fireEvent.focus(retryButton)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Run this request again')
    fireEvent.blur(retryButton)

    const inboxHeading = await screen.findByRole('heading', { name: 'North contract' })
    expect(inboxHeading).toHaveAttribute('title', 'North contract')
    const article = inboxHeading.closest('article') as HTMLElement
    const timeEl = article.querySelector('time')
    expect(timeEl).toHaveAttribute('title')

    const markHandled = within(article).getByRole('button', { name: 'Mark handled' })
    fireEvent.mouseEnter(markHandled)
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      'Mark this message as handled in your inbox',
    )
  })
})
