// The Studio write lock: while any Studio write is in flight, the shell rail
// stays held and every mutation control is disabled. Split out of
// studio-view.test.tsx so both files stay under the size cap. The bridge is
// mocked: what matters is what the screen holds and disables, not the store.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StudioPlugin } from '../../shared/studio'
import { resetStudioDrafts } from './studio-shared'
import { StudioView } from './studio-view'

const plugin = (overrides: Partial<StudioPlugin> = {}): StudioPlugin => ({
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
  revision: 2,
  createdAt: 1,
  updatedAt: 1_772_611_200_000,
  ...overrides,
})

const bridge = (overrides: Record<string, unknown> = {}) => ({
  listStudioPlugins: vi.fn(async () => ({ ok: true as const, data: { plugins: [] } })),
  listStudioPublications: vi.fn(async () => ({
    ok: true as const,
    data: { publications: [] },
  })),
  getStudioPlugin: vi.fn(),
  createStudioPlugin: vi.fn(),
  updateStudioPlugin: vi.fn(),
  deleteStudioPlugin: vi.fn(),
  publishStudioPlugin: vi.fn(),
  decideStudioPublication: vi.fn(),
  runPlugin: vi.fn(),
  ...overrides,
})

const install = (desk: ReturnType<typeof bridge>): void => {
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
}

beforeEach(() => resetStudioDrafts())

/** The App's rail shape: a destination button held while a Studio write is in flight. */
function RailHarness() {
  const [writing, setWriting] = useState(false)
  return (
    <div>
      <button type="button" disabled={writing}>
        Desk
      </button>
      <StudioView onWriteInFlightChange={setWriting} />
    </div>
  )
}

describe('Studio write lock', () => {
  // Pins: the rail staying live during a Studio save, whose outcome is then lost.
  it.each([
    [
      'a failure',
      { ok: false as const, error: { code: 'STUDIO_REVISION_CONFLICT', message: 'stale' } },
    ],
    ['a success', { ok: true as const, data: { plugin: plugin({ revision: 3 }) } }],
  ])('holds the rail during a save and releases it on %s', async (_name, outcome) => {
    let settle: ((value: unknown) => void) | undefined
    const pending = new Promise<unknown>((resolve) => {
      settle = resolve
    })
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({
          ok: true as const,
          data: { plugins: [plugin()] },
        })),
        updateStudioPlugin: vi.fn(() => pending),
      }),
    )
    render(<RailHarness />)

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))

    expect(screen.getByRole('button', { name: 'Desk' })).toBeDisabled()
    await act(async () => settle?.(outcome))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Desk' })).toBeEnabled())
  })

  // Pins: a second delete starting while the first is in flight. Disabled
  // controls make that unreachable from the pointer (the busy count in the
  // view is defence in depth for any other path), and Keep plugin looking
  // like a cancel for a write that cannot be cancelled.
  it('disables other deletes and Keep plugin while a delete is in flight and holds the rail until it settles', async () => {
    const settles: Array<(value: unknown) => void> = []
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({
          ok: true as const,
          data: {
            plugins: [
              plugin({ id: 'first', name: 'First' }),
              plugin({ id: 'second', name: 'Second' }),
            ],
          },
        })),
        deleteStudioPlugin: vi.fn(
          () =>
            new Promise<unknown>((resolve) => {
              settles.push(resolve)
            }),
        ),
      }),
    )
    render(<RailHarness />)

    const deleteButtons = await screen.findAllByRole('button', { name: 'Delete' })
    fireEvent.click(deleteButtons[0] as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Delete plugin' }))

    expect(screen.getByRole('button', { name: 'Keep plugin' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Delete plugin' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Desk' })).toBeDisabled()
    expect(screen.getByText("Deleting 'first'…")).toBeInTheDocument()

    // The other row's delete opener is held too, and activating it starts nothing.
    expect(deleteButtons[1]).toBeDisabled()
    fireEvent.click(deleteButtons[1] as HTMLElement)
    expect(settles).toHaveLength(1)

    await act(async () => settles[0]?.({ ok: true, data: { id: 'first', deleted: true } }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Desk' })).toBeEnabled())
  })
})
