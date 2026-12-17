// The rail face in the real App (slice C of #106, spec C1/C4).
//
// Contract: the gradient `<span>` of the brand row is replaced by `<FaceSlot slot="rail" />`: it is
// the FIRST child of the brand row, before the wordmark, `aria-hidden="true"`, with nothing
// focusable inside it. The wordmark renders `AGENT_NAME` ('Nexuus Bot'). Nobody carries the old
// gradient any more. The nav and version footer remain under the face, which
// is out of the Tab order, and a modal slot mounted next to the app hides the rail face and brings
// it back when it is removed.
//
// jsdom does not walk the tab order, and @testing-library/user-event is not installed, so the Tab
// check computes the order the browser would use (document order over focusable, tabindex >= 0
// elements) and asserts the first stop; the packaged-app spec (e2e/face-rail.spec.ts) presses the
// real Tab key.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AppGetVersionResult,
  BriefIpcResult,
  InboxListResult,
} from '../../shared/ipc-contract'
import { App } from './App'
import FaceSlot from './face/FaceSlot'
import { AGENT_NAME } from './face/name'
import { resetFaceStore } from './face/store'

const FOCUSABLE =
  'a[href], button, input, select, textarea, summary, iframe, [contenteditable], [tabindex]'

const EMPTY_BRIEF: BriefIpcResult = {
  ok: true,
  data: {
    generatedAt: 1_772_611_200_000,
    workbook: { status: 'no-baseline' },
    inbox: { unreadCount: 0, items: [] },
  },
}

const getVersion = vi.fn(
  async (): Promise<AppGetVersionResult> => ({
    ok: true,
    data: {
      version: '1.2.3',
      electron: '45.6.1',
      chrome: '140.0.0.0',
      node: '24.0.0',
      platform: 'win32',
    },
  }),
)

const getBrief = vi.fn(async (): Promise<BriefIpcResult> => EMPTY_BRIEF)

beforeEach(() => {
  resetFaceStore()
  getBrief.mockReset()
  getBrief.mockResolvedValue(EMPTY_BRIEF)
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      getVersion,
      getBrief,
      getWorkView: vi.fn(async () => ({
        ok: true as const,
        data: {
          generatedAt: 1,
          note: 'Nothing is waiting.',
          sources: [],
          items: [],
        },
      })),
      listInbox: vi.fn(async (): Promise<InboxListResult> => ({ ok: true, data: [] })),
      checkDataSource: vi.fn(async () => ({
        ok: true as const,
        data: { status: 'found' as const },
      })),
      getDataSource: vi.fn(async () => ({
        ok: true as const,
        data: { path: 'C:/desk', isDefault: true },
      })),
    },
  })
})

afterEach(() => {
  resetFaceStore()
})

/** Renders the app and waits for its first async reads, so no update lands outside act. */
const renderApp = async () => {
  const view = render(<App />)
  await screen.findByRole('region', { name: 'Opening brief' })
  await screen.findByText('Version 1.2.3')
  return view
}

const railSlot = (container: HTMLElement): HTMLElement => {
  const slot = container.querySelector<HTMLElement>('[data-face-slot="rail"]')
  if (!slot) throw new Error('no [data-face-slot="rail"] in the rail')
  return slot
}

/** Elements a browser would visit with Tab, in order (tabindex >= 0, enabled, not hidden). */
const tabOrder = (root: ParentNode): HTMLElement[] =>
  [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) =>
      // aria-hidden does NOT take an element out of the tab order, so it is deliberately not filtered.
      element.tabIndex >= 0 && !(element as HTMLButtonElement).disabled,
  )

describe('the brand row carries the face', () => {
  it('has the rail slot as the first child of the brand row, before the wordmark', async () => {
    const { container } = await renderApp()
    const slot = railSlot(container)
    const brandRow = slot.parentElement
    expect(brandRow).not.toBeNull()
    expect(brandRow?.firstElementChild).toBe(slot)

    const wordmark = within(brandRow as HTMLElement).getByText(AGENT_NAME)
    expect(
      slot.compareDocumentPosition(wordmark) & Node.DOCUMENT_POSITION_FOLLOWING,
      'the face comes before the wordmark',
    ).toBeTruthy()
    // The brand row sits at the top of the rail, above the navigation.
    const nav = screen.getByRole('navigation', { name: 'Desk navigation' })
    expect(brandRow?.compareDocumentPosition(nav)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('renders one real face in the slot: two eyes, idle at rest', async () => {
    const { container } = await renderApp()
    const slot = railSlot(container)
    expect(container.querySelectorAll('[data-face-slot]')).toHaveLength(1)
    expect(slot.querySelectorAll('.face-box')).toHaveLength(1)
    expect(slot.querySelectorAll('.face-eye')).toHaveLength(2)
    expect(slot.querySelector('.face-box')).toHaveAttribute('data-mood', 'idle')
  })

  it('shows the wordmark "Nexuus Bot" and nothing shorter', async () => {
    await renderApp()
    expect(AGENT_NAME).toBe('Nexuus Bot')
    expect(screen.getByText('Nexuus Bot')).toBeInTheDocument()
    expect(screen.queryByText('Nexuus')).not.toBeInTheDocument()
  })

  it('keeps the brand row wrapper classes', async () => {
    const { container } = await renderApp()
    const brandRow = railSlot(container).parentElement as HTMLElement
    for (const cls of ['flex', 'items-center', 'gap-2.5', 'px-2.5', 'py-1']) {
      expect(brandRow).toHaveClass(cls)
    }
  })

  it('hides the face from assistive technology and holds nothing focusable', async () => {
    const { container } = await renderApp()
    const slot = railSlot(container)
    expect(slot).toHaveAttribute('aria-hidden', 'true')
    expect(slot.querySelectorAll(FOCUSABLE)).toHaveLength(0)
    expect(slot.matches(FOCUSABLE)).toBe(false)
    expect(slot.querySelector('[tabindex]')).toBeNull()
    // Not reachable by role either: the nav buttons are the only buttons in the rail.
    expect(within(slot).queryAllByRole('button')).toHaveLength(0)
  })

  it('no element in the rail carries the old gradient mark', async () => {
    const { container } = await renderApp()
    const aside = container.querySelector('aside') as HTMLElement
    expect(aside).not.toBeNull()
    for (const element of [aside, ...aside.querySelectorAll('*')]) {
      expect(
        element.getAttribute('class') ?? '',
        `<${element.tagName.toLowerCase()}> still carries the gradient`,
      ).not.toContain('bg-[radial-gradient')
    }
  })
})

describe('the rest of the rail is unchanged', () => {
  it('keeps the navigation with Desk current', async () => {
    await renderApp()
    const nav = screen.getByRole('navigation', { name: 'Desk navigation' })
    const buttons = within(nav).getAllByRole('button')
    expect(buttons.map((button) => button.textContent)).toEqual([
      'Desk',
      'Inbox',
      'Calendar',
      'Agents',
      'Memory',
      'Activity',
      'Studio',
      'Settings',
    ])
    expect(buttons[0]).toHaveAttribute('aria-current', 'page')
    for (const button of buttons.slice(1)) expect(button).not.toHaveAttribute('aria-current')
  })

  it('keeps the footer: the local-only line and the version', async () => {
    const { container } = await renderApp()
    const aside = container.querySelector('aside') as HTMLElement
    expect(
      within(aside).getByText('Local sources. AI uses your configured provider.'),
    ).toBeInTheDocument()
    expect(within(aside).getByText('Version 1.2.3')).toBeInTheDocument()
    // The footer is the last block of the rail, below the navigation.
    const nav = screen.getByRole('navigation', { name: 'Desk navigation' })
    const note = screen.getByText('Local sources. AI uses your configured provider.')
    expect(nav.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('still opens on the Desk heading', async () => {
    await renderApp()
    expect(screen.getByRole('heading', { level: 1, name: 'Desk' })).toBeInTheDocument()
  })

  it('keeps the rail face blocked across desk tabs while the desk is still broken', async () => {
    getBrief.mockResolvedValue({
      ok: true,
      data: {
        generatedAt: 1_772_611_200_000,
        workbook: { status: 'invalid', expectedPath: 'C:/desk/workbook.csv' },
        inbox: { unreadCount: 0, items: [] },
      },
    })
    const { container } = await renderApp()
    const face = railSlot(container).querySelector('.face-box')
    await waitFor(() => expect(face).toHaveAttribute('data-mood', 'blocked'), {
      timeout: 3000,
    })
    expect(screen.getByText('Desk needs attention: Workbook unavailable.')).toBeInTheDocument()

    // The face lives in the rail, so leaving the Desk tab must not clear it.
    fireEvent.click(screen.getByRole('button', { name: 'Inbox' }))
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'Inbox' })).toBeInTheDocument(),
    )
    expect(face).toHaveAttribute('data-mood', 'blocked')
    expect(screen.getByText('Desk needs attention: Workbook unavailable.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Desk' }))
    await screen.findByRole('region', { name: 'Opening brief' })
    await waitFor(() => expect(face).toHaveAttribute('data-mood', 'blocked'))
  })
})

describe('keyboard order', () => {
  it('offers a first keyboard stop that skips grouped navigation and the decorative face', async () => {
    const { container } = await renderApp()
    const order = tabOrder(container)
    const slot = railSlot(container)
    const skip = screen.getByRole('button', { name: 'Skip to content' })
    expect(order[0]).toBe(skip)
    expect(order[1]).toBe(
      within(screen.getByRole('region', { name: 'Daily work' })).getByRole('button', {
        name: 'Desk',
      }),
    )
    fireEvent.click(skip)
    expect(screen.getByRole('heading', { level: 1, name: 'Desk' })).toHaveFocus()
    expect(order.some((element) => slot.contains(element))).toBe(false)
    // The face really is in the DOM before the nav, so only its inertness keeps it out of the order.
    expect(
      slot.compareDocumentPosition(order[1] as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })
})

describe('the modal slot takes over the face', () => {
  it('hides the rail face while a modal slot is mounted and brings it back when removed', async () => {
    const { container, rerender } = await renderApp()
    expect(container.querySelector('[data-face-slot="rail"]')).not.toBeNull()

    rerender(
      <>
        <App />
        <FaceSlot slot="modal" />
      </>,
    )
    expect(container.querySelector('[data-face-slot="rail"]')).toBeNull()
    expect(container.querySelectorAll('[data-face-slot="modal"]')).toHaveLength(1)
    // The brand row keeps its wordmark with the face hidden.
    expect(screen.getByText('Nexuus Bot')).toBeInTheDocument()

    rerender(<App />)
    expect(container.querySelector('[data-face-slot="rail"]')).not.toBeNull()
    expect(container.querySelector('[data-face-slot="modal"]')).toBeNull()
  })
})
