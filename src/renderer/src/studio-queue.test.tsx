// The Studio publication queue's states, each row naming the regression it
// pins. The backend is mocked at the bridge: these tests own what the screen shows.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StudioPlugin, StudioPublication } from '../../shared/studio'
import { getRefusalReason, resetStudioDrafts } from './studio-shared'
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

const publication = (overrides: Partial<StudioPublication> = {}): StudioPublication => ({
  pendingId: 'pub-1',
  submission: plugin(),
  status: 'pending-review',
  changelog: 'First review.',
  validation: { ok: true, failures: [] },
  licenseGrant: true,
  revision: 1,
  createdAt: 1,
  decidedAt: null,
  decisionReason: null,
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

describe('Studio queue', () => {
  // Pins: a decide conflict being shown as a generic failure, or Refresh not re-reading the queue.
  it('reports a decide conflict and Refresh re-reads the queue', async () => {
    const desk = bridge({
      listStudioPublications: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, data: { publications: [publication()] } })
        .mockResolvedValue({
          ok: true,
          data: { publications: [publication({ status: 'approved', revision: 2 })] },
        }),
      decideStudioPublication: vi.fn(async () => ({
        ok: false as const,
        error: {
          code: 'STUDIO_REVISION_CONFLICT',
          message: 'The record "pub-1" is at revision 2, not 1.',
        },
      })),
    })
    install(desk)
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Approve publication' }))

    expect(await screen.findByText('This publication was decided elsewhere.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    await waitFor(() => expect(desk.listStudioPublications).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('Approved')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh queue' }))
    await waitFor(() => expect(desk.listStudioPublications).toHaveBeenCalledTimes(3))
  })
  // Pins: a refusal leaving without a reason, or the reason not being sent and shown.
  it('refuses a decision without a reason locally, then sends and shows the reason', async () => {
    const decide = vi.fn(async () => ({
      ok: true as const,
      data: {
        publication: publication({
          status: 'rejected' as const,
          revision: 2,
          decisionReason: 'Not ready.',
        }),
      },
    }))
    const desk = bridge({
      listStudioPublications: vi.fn(async () => ({
        ok: true as const,
        data: { publications: [publication()] },
      })),
      decideStudioPublication: decide,
    })
    install(desk)
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Refuse publication' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send refusal' }))

    expect(await screen.findByText('Say why this publication is refused.')).toBeInTheDocument()
    expect(decide).not.toHaveBeenCalled()

    const reason = screen.getByLabelText('Reason for refusing')
    expect(reason).toHaveAttribute('aria-invalid', 'true')
    expect(reason).toHaveAttribute(
      'aria-describedby',
      'studio-reason-count-pub-1 studio-reason-error-pub-1',
    )
    fireEvent.change(reason, { target: { value: 'Not ready.' } })
    expect(screen.queryByText('Say why this publication is refused.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Send refusal' }))

    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith({
        pendingId: 'pub-1',
        revision: 1,
        decision: { decision: 'reject', reason: 'Not ready.' },
      }),
    )
    expect(await screen.findByText('Decision reason: Not ready.')).toBeInTheDocument()
  })
  // Pins: a publication's failing checks being hidden behind a green summary.
  it('shows each failing check on a publication row', async () => {
    install(
      bridge({
        listStudioPublications: vi.fn(async () => ({
          ok: true as const,
          data: {
            publications: [
              publication({
                validation: {
                  ok: false,
                  failures: [{ code: 'manifest.id', message: 'Missing id.' }],
                },
              }),
            ],
          },
        })),
      }),
    )
    render(<StudioView />)

    expect(await screen.findByText('Checks: manifest.id: Missing id.')).toBeInTheDocument()
  })
  // Pins: a queue read failure being swallowed, or its Retry not re-reading.
  it('shows the queue error and its Retry re-reads the queue', async () => {
    const desk = bridge({
      listStudioPublications: vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          error: { code: 'STUDIO_UNAVAILABLE', message: 'The Studio store is unavailable.' },
        })
        .mockResolvedValue({ ok: true, data: { publications: [] } }),
    })
    install(desk)
    render(<StudioView />)

    const region = screen.getByRole('region', { name: 'Publication queue' })
    const alert = await within(region).findByRole('alert')
    expect(alert).toHaveAttribute('data-error-code', 'STUDIO_UNAVAILABLE')

    fireEvent.click(within(region).getByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(desk.listStudioPublications).toHaveBeenCalledTimes(2))
    expect(
      await within(region).findByText(
        'Nothing is waiting for review. Submit a plugin from the editor.',
      ),
    ).toBeInTheDocument()
  })
  // Pins: a non-conflict decide failure and a rejected decide both losing their error.
  it('keeps a decide failure visible with its own code', async () => {
    const decide = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        error: { code: 'STUDIO_NOT_FOUND', message: 'No publication has that id.' },
      })
      .mockRejectedValueOnce(new Error('ipc gone'))
    install(
      bridge({
        listStudioPublications: vi.fn(async () => ({
          ok: true as const,
          data: { publications: [publication()] },
        })),
        decideStudioPublication: decide,
      }),
    )
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Approve publication' }))
    expect(await screen.findByText('No publication has that id.')).toHaveAttribute(
      'data-error-code',
      'STUDIO_NOT_FOUND',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Approve publication' }))
    expect(await screen.findByText('The main process did not respond.')).toHaveAttribute(
      'data-error-code',
      'INTERNAL',
    )
  })
  // Pins: Escape leaving the refusal form open, or Keep review dropping its focus.
  it('Escape and Keep review both close the refusal form back to its button', async () => {
    install(
      bridge({
        listStudioPublications: vi.fn(async () => ({
          ok: true as const,
          data: { publications: [publication()] },
        })),
      }),
    )
    render(<StudioView />)

    const refuse = await screen.findByRole('button', { name: 'Refuse publication' })
    fireEvent.click(refuse)
    fireEvent.keyDown(screen.getByLabelText('Reason for refusing'), { key: 'Escape' })
    expect(screen.queryByLabelText('Reason for refusing')).toBeNull()
    expect(refuse).toHaveFocus()

    fireEvent.click(refuse)
    fireEvent.click(screen.getByRole('button', { name: 'Keep review' }))
    expect(screen.queryByLabelText('Reason for refusing')).toBeNull()
    expect(refuse).toHaveFocus()
  })
  // Pins: the editor's save and publish results never reaching the list and queue.
  it('reloads the list after a save and the queue after a publish', async () => {
    const desk = bridge({
      listStudioPlugins: vi.fn(async () => ({
        ok: true as const,
        data: { plugins: [plugin()] },
      })),
      updateStudioPlugin: vi.fn(async () => ({
        ok: true as const,
        data: { plugin: plugin({ revision: 3 }) },
      })),
      publishStudioPlugin: vi.fn(async () => ({
        ok: true as const,
        data: { publication: publication() },
      })),
    })
    install(desk)
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))
    await waitFor(() => expect(desk.listStudioPlugins).toHaveBeenCalledTimes(2))

    fireEvent.change(screen.getByLabelText('Changelog'), {
      target: { value: 'First release.' },
    })
    fireEvent.click(screen.getByLabelText(/I grant this desk/))
    fireEvent.click(screen.getByRole('button', { name: 'Publish for review' }))
    await waitFor(() => expect(desk.listStudioPublications).toHaveBeenCalledTimes(2))
    expect(await screen.findByText(/Submitted as pub-1\./)).toBeInTheDocument()
  })
  // Pins: a contract-length changelog overflowing its row (design master rule 7).
  it('wraps a long unbroken changelog instead of overflowing its row', async () => {
    const changelog = 'x'.repeat(4000)
    install(
      bridge({
        listStudioPublications: vi.fn(async () => ({
          ok: true as const,
          data: { publications: [publication({ changelog })] },
        })),
      }),
    )
    render(<StudioView />)

    const text = await screen.findByText(changelog)
    expect(text).toHaveClass('break-words')
    expect(text.textContent).toBe(changelog)
  })
  // Pins: a refusal reason past the contract bound reaching main as a generic INVALID_PAYLOAD.
  it('blocks a refusal reason past 2000 characters', async () => {
    const decide = vi.fn()
    install(
      bridge({
        listStudioPublications: vi.fn(async () => ({
          ok: true as const,
          data: { publications: [publication()] },
        })),
        decideStudioPublication: decide,
      }),
    )
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Refuse publication' }))
    fireEvent.change(screen.getByLabelText('Reason for refusing'), {
      target: { value: 'x'.repeat(2001) },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send refusal' }))

    expect(await screen.findByText('Keep the reason to 2000 characters.')).toBeInTheDocument()
    expect(decide).not.toHaveBeenCalled()
  })
  // Pins: a stored verdict rendered as a green line when it failed without findings.
  it.each<[string, StudioPublication['validation'], string]>([
    ['passed', { ok: true, failures: [] }, 'Checks passed.'],
    ['failed with no detail', { ok: false, failures: [] }, 'Checks did not pass.'],
    [
      'failed with findings',
      { ok: false, failures: [{ code: 'manifest.id', message: 'Missing id.' }] },
      'Checks: manifest.id: Missing id.',
    ],
  ])('renders the stored checks verdict: %s', async (_name, validation, expected) => {
    install(
      bridge({
        listStudioPublications: vi.fn(async () => ({
          ok: true as const,
          data: { publications: [publication({ validation })] },
        })),
      }),
    )
    render(<StudioView />)

    expect(await screen.findByText(expected)).toBeInTheDocument()
  })
  // Pins: a refusal reason lost on a rail switch, or the window closing over it.
  it('keeps a refusal reason across an unmount', async () => {
    install(
      bridge({
        listStudioPublications: vi.fn(async () => ({
          ok: true as const,
          data: { publications: [publication()] },
        })),
      }),
    )
    const first = render(<StudioView />)
    fireEvent.click(await first.findByRole('button', { name: 'Refuse publication' }))
    fireEvent.change(first.getByLabelText('Reason for refusing'), {
      target: { value: 'Not ready.' },
    })

    first.unmount()
    render(<StudioView />)
    fireEvent.click(await screen.findByRole('button', { name: 'Refuse publication' }))

    expect(screen.getByLabelText('Reason for refusing')).toHaveValue('Not ready.')
  })
  // Pins: a refusal reason outliving the publication it belongs to.
  it('prunes a refusal reason when its publication is no longer pending', async () => {
    let rows: StudioPublication[] = [publication()]
    install(
      bridge({
        listStudioPublications: vi.fn(async () => ({
          ok: true as const,
          data: { publications: rows },
        })),
      }),
    )
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Refuse publication' }))
    fireEvent.change(screen.getByLabelText('Reason for refusing'), {
      target: { value: 'Not ready.' },
    })
    expect(getRefusalReason('pub-1')).toBe('Not ready.')

    rows = [publication({ status: 'approved', revision: 2, decisionReason: 'Done elsewhere.' })]
    fireEvent.click(screen.getByRole('button', { name: 'Refresh queue' }))

    await waitFor(() => expect(getRefusalReason('pub-1')).toBe(''))
  })

  // Pins: a delete not holding the shell lock, or its busy state being silent.
  it('holds the rail during a delete and announces it', async () => {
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
        deleteStudioPlugin: vi.fn(() => pending),
      }),
    )
    render(<RailHarness />)

    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete plugin' }))

    expect(screen.getByRole('button', { name: 'Desk' })).toBeDisabled()
    expect(screen.getByText("Deleting 'my-plugin'…")).toBeInTheDocument()
    await act(async () => settle?.({ ok: true, data: { id: 'my-plugin', deleted: true } }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Desk' })).toBeEnabled())
  })

  // Pins: a decide not holding the shell lock, or its busy state being silent.
  it('holds the rail during a decide and announces it', async () => {
    let settle: ((value: unknown) => void) | undefined
    const pending = new Promise<unknown>((resolve) => {
      settle = resolve
    })
    install(
      bridge({
        listStudioPublications: vi.fn(async () => ({
          ok: true as const,
          data: { publications: [publication()] },
        })),
        decideStudioPublication: vi.fn(() => pending),
      }),
    )
    render(<RailHarness />)

    fireEvent.click(await screen.findByRole('button', { name: 'Approve publication' }))

    expect(screen.getByRole('button', { name: 'Desk' })).toBeDisabled()
    expect(screen.getByText('Recording the decision…')).toBeInTheDocument()
    await act(async () =>
      settle?.({
        ok: true,
        data: { publication: publication({ status: 'approved', revision: 2 }) },
      }),
    )
    await waitFor(() => expect(screen.getByRole('button', { name: 'Desk' })).toBeEnabled())
  })
  // Pins: a second decision starting while the first is in flight. Disabled
  // controls make that unreachable from the pointer (the busy count in the
  // view is defence in depth for any other path), and Keep review looking
  // like a cancel while deleting the stored reason for a sent IPC.
  it('disables other decisions and Keep review while a decision is in flight and holds the rail until it settles', async () => {
    const settles: Array<(value: unknown) => void> = []
    install(
      bridge({
        listStudioPublications: vi.fn(async () => ({
          ok: true as const,
          data: {
            publications: [publication(), publication({ pendingId: 'pub-2' })],
          },
        })),
        decideStudioPublication: vi.fn(
          () =>
            new Promise<unknown>((resolve) => {
              settles.push(resolve)
            }),
        ),
      }),
    )
    render(<RailHarness />)

    const refuseButtons = await screen.findAllByRole('button', { name: 'Refuse publication' })
    fireEvent.click(refuseButtons[0] as HTMLElement)
    fireEvent.change(screen.getByLabelText('Reason for refusing'), {
      target: { value: 'Not ready.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send refusal' }))

    expect(screen.getByRole('button', { name: 'Keep review' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Desk' })).toBeDisabled()
    expect(getRefusalReason('pub-1')).toBe('Not ready.')
    const approveButtons = screen.getAllByRole('button', { name: 'Approve publication' })
    expect(approveButtons[1]).toBeDisabled()
    expect(refuseButtons[1]).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Send refusal' })).toBeDisabled()

    // Activating the other row's held controls starts no second decision.
    fireEvent.click(approveButtons[1] as HTMLElement)
    expect(settles).toHaveLength(1)
    expect(getRefusalReason('pub-1')).toBe('Not ready.')

    await act(async () =>
      settles[0]?.({
        ok: true,
        data: { publication: publication({ status: 'rejected', revision: 2 }) },
      }),
    )
    await waitFor(() => expect(screen.getByRole('button', { name: 'Desk' })).toBeEnabled())
  })

  // Pins: an empty desk rendering as a dead end, or the empty state offering more than one action.
  it('offers one action when nothing is authored, and says the queue is empty', async () => {
    install(bridge())
    render(<StudioView />)

    const region = screen.getByRole('region', { name: 'Your plugins' })
    expect(await within(region).findByText(/Nothing is authored here yet/)).toBeInTheDocument()
    expect(
      within(region)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Start a plugin'])
    expect(
      await screen.findByText('Nothing is waiting for review. Submit a plugin from the editor.'),
    ).toBeInTheDocument()
  })
})
