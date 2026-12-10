import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { AskView } from './ask-view'
import { DeskView } from './desk-view'
import { EndpointView } from './endpoint-view'
import { InboxView } from './inbox-view'
import { SETTING_HINTS } from './settings-meta'
import { SettingsView } from './settings-view'
import { HintTooltip, Tooltip } from './tooltip'
import { UpdatePanel } from './update-panel'

/**
 * Stub layout: the trigger sits at `triggerTop` and the bubble at `bubbleLeft`.
 * The bubble rect includes its own applied margin, like a real layout pass, so
 * a non-idempotent clamp shows up as oscillation instead of passing silently.
 */
const mockRects = (model: { triggerTop: number; bubbleLeft: number }): (() => void) => {
  const original = HTMLElement.prototype.getBoundingClientRect
  HTMLElement.prototype.getBoundingClientRect = function () {
    const isBubble = this.getAttribute('role') === 'tooltip'
    const marginRight = Number.parseFloat(this.style.marginRight) || 0
    const appliedX =
      marginRight === 0 ? Number.parseFloat(this.style.marginLeft) || 0 : -marginRight
    const [top, left, height, width] = isBubble
      ? [model.triggerTop - 30, model.bubbleLeft + appliedX, 30, 100]
      : [model.triggerTop, 10, 20, 80]
    return {
      top,
      left,
      height,
      width,
      bottom: top + height,
      right: left + width,
      x: left,
      y: top,
      toJSON: () => ({}),
    }
  }
  return () => {
    HTMLElement.prototype.getBoundingClientRect = original
  }
}

describe('Tooltip', () => {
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

  it('shows on hover, hides on mouse leave, and swaps the native title for token-only styling', () => {
    render(
      <Tooltip content="What needs you now" side="right" className="flex">
        <button type="button">Desk</button>
      </Tooltip>,
    )

    const button = screen.getByRole('button', { name: 'Desk' })
    expect(button).toHaveAttribute('title', 'What needs you now')
    expect(button).not.toHaveAttribute('aria-describedby')
    fireEvent.mouseEnter(button)

    const tip = screen.getByRole('tooltip')
    expect(tip).toHaveTextContent('What needs you now')
    expect(button).toHaveAttribute('aria-describedby', tip.id)
    expect(button).not.toHaveAttribute('title')
    expect(tip.className).toContain('bg-[var(--surface-3)]')
    expect(tip.className).toContain('border-[var(--rule-strong)]')
    expect(tip.className).toContain('text-[var(--text)]')
    expect(tip.className).toContain('rounded-[var(--r-control)]')
    expect(tip.className).toContain('left-full')
    expect(tip.className).not.toMatch(/shadow|gradient|#[0-9a-fA-F]{3,8}/)

    fireEvent.mouseLeave(button)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    expect(button).toHaveAttribute('title', 'What needs you now')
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

  it('closes when the focused trigger becomes disabled', () => {
    const { rerender } = render(
      <Tooltip content="Temporary hint">
        <button type="button">Action</button>
      </Tooltip>,
    )

    const button = screen.getByRole('button', { name: 'Action' })
    fireEvent.focus(button)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Temporary hint')

    rerender(
      <Tooltip content="Temporary hint">
        <button type="button" disabled>
          Action
        </button>
      </Tooltip>,
    )
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('flips below when there is no room above the trigger', () => {
    const restore = mockRects({ triggerTop: 4, bubbleLeft: 10 })
    try {
      render(
        <Tooltip content="Edge hint">
          <button type="button">Edge</button>
        </Tooltip>,
      )
      fireEvent.focus(screen.getByRole('button', { name: 'Edge' }))
      expect(screen.getByRole('tooltip').className).toContain('top-full')
    } finally {
      restore()
    }
  })

  it('re-measures on ancestor scroll without oscillating the horizontal clamp', () => {
    const model = { triggerTop: 100, bubbleLeft: 10 }
    const restore = mockRects(model)
    const remove = vi.spyOn(window, 'removeEventListener')
    try {
      const { unmount } = render(
        <div data-testid="scroller" style={{ overflowY: 'auto' }}>
          <Tooltip content="Scrolled hint">
            <button type="button">Scrolled</button>
          </Tooltip>
        </div>,
      )
      fireEvent.focus(screen.getByRole('button', { name: 'Scrolled' }))
      expect(screen.getByRole('tooltip').className).toContain('bottom-full')

      model.triggerTop = 4
      fireEvent.scroll(screen.getByTestId('scroller'))
      expect(screen.getByRole('tooltip').className).toContain('top-full')

      model.bubbleLeft = 1000
      const clamp = `-${1000 + 100 - (window.innerWidth - 8)}px`
      fireEvent.scroll(screen.getByTestId('scroller'))
      expect(screen.getByRole('tooltip').style.marginLeft).toBe(clamp)
      fireEvent.scroll(screen.getByTestId('scroller'))
      expect(screen.getByRole('tooltip').style.marginLeft).toBe(clamp)

      unmount()
      expect(remove).toHaveBeenCalledWith('scroll', expect.any(Function), { capture: true })
    } finally {
      restore()
      remove.mockRestore()
    }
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
  it('renders a keyboard-focusable hint trigger named by its label without a button role', () => {
    render(
      <>
        <HintTooltip label="Base URL" hint="Example hint" />
        <HintTooltip label="Model" hint="Which model answers" />
      </>,
    )

    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Model' })).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'More information' })).not.toBeInTheDocument()

    const trigger = screen.getByRole('img', { name: 'Base URL' })
    expect(trigger).toHaveAttribute('tabindex', '0')
    expect(trigger).toHaveAttribute('title', 'Example hint')
    const svg = trigger.querySelector('svg')
    expect(svg).toHaveAttribute('aria-hidden', 'true')
    expect(svg).toHaveAttribute('focusable', 'false')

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
    const deskButton = screen.getByRole('button', { name: 'Desk' })
    fireEvent.focus(deskButton)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    fireEvent.blur(deskButton)
    fireEvent.focus(inboxButton)
    expect(screen.getAllByRole('tooltip')).toHaveLength(1)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Messages and requests')

    fireEvent.mouseEnter(settingsButton)
    expect(screen.getAllByRole('tooltip')).toHaveLength(1)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Endpoints, local data and models')

    fireEvent.keyDown(settingsButton, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it('wires field tooltips beside Endpoint and UpdatePanel labels while Settings keeps inline hints', async () => {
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
    expect(screen.getByRole('textbox', { name: 'Base URL' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Model' })).toBeInTheDocument()
    expect(screen.getByLabelText(/^AI key/)).toBeInTheDocument()
    expect(await screen.findByRole('combobox', { name: 'Update channel' })).toBeInTheDocument()

    const aiCallsHint = screen.queryByRole('img', {
      name: 'AI calls (assistant and research)',
    })
    expect(aiCallsHint).toBeNull()
    expect(screen.getByText(SETTING_HINTS.endpoint_enabled ?? '')).toBeInTheDocument()

    const baseHint = screen.getByRole('img', { name: 'Base URL' })
    fireEvent.mouseEnter(baseHint)
    expect(screen.getByRole('tooltip')).toHaveTextContent(SETTING_HINTS.llm_base ?? '')
    fireEvent.mouseLeave(baseHint)

    const channelHint = screen.getByRole('img', { name: 'Update channel' })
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
        onOpenConsole={vi.fn(async () => true)}
      />,
    )

    const providerHint = screen.getByRole('img', { name: 'Provider' })
    fireEvent.focus(providerHint)
    expect(screen.getByRole('tooltip')).toHaveTextContent(/preset provider/i)
    fireEvent.blur(providerHint)

    const modelHint = screen.getByRole('img', { name: 'Model' })
    fireEvent.mouseEnter(modelHint)
    expect(screen.getByRole('tooltip')).toHaveTextContent(SETTING_HINTS.llm_model ?? '')
  })

  it('wires the Ask tooltip and leaves inbox metadata as plain text', async () => {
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
    expect(retryButton).not.toHaveAttribute('title')
    fireEvent.focus(retryButton)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    fireEvent.blur(retryButton)

    const inboxHeading = await screen.findByRole('heading', { name: 'North contract' })
    expect(inboxHeading).not.toHaveAttribute('title')
    const article = inboxHeading.closest('article') as HTMLElement
    const timeEl = article.querySelector('time')
    expect(timeEl).toHaveAttribute('title')

    const markHandled = within(article).getByRole('button', { name: 'Mark handled' })
    expect(markHandled).not.toHaveAttribute('title')
    fireEvent.mouseEnter(markHandled)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })
})
