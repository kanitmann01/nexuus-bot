// The Studio screen's states, each row naming the regression it pins. The
// backend is mocked at the bridge: these tests own what the screen shows.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginRunResult } from '../../shared/plugins'
import type { StudioPlugin, StudioPublication } from '../../shared/studio'
import {
  getRefusalReason,
  hasStudioDraft,
  NEW_DRAFT_KEY,
  pluginDraftKey,
  resetStudioDrafts,
} from './studio-shared'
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

const runResult = (overrides: Partial<PluginRunResult> = {}): PluginRunResult => ({
  pluginId: 'my-plugin',
  version: '0.1.0',
  state: 'ok',
  cause: '',
  checkedAt: '2026-01-01T00:00:00.000Z',
  elements: [],
  source: {
    type: 'json-watch',
    state: 'ok',
    reason: '',
    human: 'Read the sample.',
    checkedAt: '2026-01-01T00:00:00.000Z',
  },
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

describe('StudioView', () => {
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

  // Pins: a typed list failure being swallowed, or Retry not re-reading both lists exactly once.
  it('shows the typed list error and Retry re-reads both lists once', async () => {
    const desk = bridge({
      listStudioPlugins: vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          error: { code: 'STUDIO_UNAVAILABLE', message: 'The Studio store is unavailable.' },
        })
        .mockResolvedValue({ ok: true, data: { plugins: [plugin()] } }),
    })
    install(desk)
    render(<StudioView />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-error-code', 'STUDIO_UNAVAILABLE')
    expect(alert).toHaveTextContent('The Studio store is unavailable.')

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByText('My plugin')).toBeInTheDocument()
    expect(desk.listStudioPlugins).toHaveBeenCalledTimes(2)
    expect(desk.listStudioPublications).toHaveBeenCalledTimes(2)
  })

  // Pins: deleting with a stale or missing revision, or a generic "Are you sure?" confirm.
  it('deletes with the row revision after a specific inline confirm, never a generic one', async () => {
    const desk = bridge({
      listStudioPlugins: vi.fn(async () => ({
        ok: true as const,
        data: { plugins: [plugin({ revision: 3 })] },
      })),
      deleteStudioPlugin: vi.fn(async () => ({
        ok: true as const,
        data: { id: 'my-plugin', deleted: true as const },
      })),
    })
    install(desk)
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))

    expect(screen.getByText(/Delete 'my-plugin'\?/)).toHaveTextContent(
      'Copies already installed keep running.',
    )
    expect(screen.queryByText(/are you sure/i)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Delete plugin' }))
    await waitFor(() =>
      expect(desk.deleteStudioPlugin).toHaveBeenCalledWith({ id: 'my-plugin', revision: 3 }),
    )
    await waitFor(() => expect(screen.queryByText(/Delete 'my-plugin'\?/)).toBeNull())
    expect(screen.queryByText('My plugin')).toBeNull()
  })

  // Pins: Escape leaving the confirm open, or losing the keyboard's place in the row.
  it('Escape closes the delete confirm and returns focus to its row button', async () => {
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({
          ok: true as const,
          data: { plugins: [plugin()] },
        })),
      }),
    )
    render(<StudioView />)

    const remove = await screen.findByRole('button', { name: 'Delete' })
    fireEvent.click(remove)
    const confirm = screen.getByText(/Delete 'my-plugin'\?/)

    fireEvent.keyDown(confirm, { key: 'Escape' })

    expect(screen.queryByText(/Delete 'my-plugin'\?/)).toBeNull()
    expect(remove).toHaveFocus()
  })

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

  // Pins: a run rendering as nothing, as markup, or an uninstalled artifact losing its pointer.
  it('renders a run as plain card text and says an uninstalled artifact cannot be installed here', async () => {
    const desk = bridge({
      listStudioPlugins: vi.fn(async () => ({
        ok: true as const,
        data: {
          plugins: [
            plugin({ id: 'first', name: 'First' }),
            plugin({ id: 'second', name: 'Second' }),
          ],
        },
      })),
      runPlugin: vi.fn(async ({ pluginId }: { pluginId: string }) =>
        pluginId === 'first'
          ? {
              ok: true as const,
              data: runResult({
                elements: [
                  { kind: 'metric', label: 'Total', value: '43' },
                  { kind: 'text', text: '<b>not markup</b>' },
                  { kind: 'status', text: 'Source is fresh' },
                  { kind: 'progress', label: 'Done', value: 1, target: 2 },
                  { kind: 'delta', label: 'Change', value: '+2' },
                  {
                    kind: 'list',
                    rows: [
                      { primary: 'first row', secondary: 'kept' },
                      { primary: 'second row', secondary: '' },
                    ],
                  },
                ],
              }),
            }
          : {
              ok: false as const,
              error: { code: 'PLUGIN_NOT_INSTALLED', message: 'Plugin second is not installed.' },
            },
      ),
    })
    install(desk)
    const { container } = render(<StudioView />)

    const runButtons = await screen.findAllByRole('button', { name: 'Run in desk' })
    fireEvent.click(runButtons[0] as HTMLElement)
    expect(await screen.findByText('Total: 43')).toBeInTheDocument()
    expect(screen.getByText('<b>not markup</b>')).toBeInTheDocument()
    expect(container.querySelector('b')).toBeNull()

    fireEvent.click(runButtons[1] as HTMLElement)
    const pointer = await screen.findByText(/This artifact is not installed on the desk/)
    expect(pointer).toHaveAttribute('data-error-code', 'PLUGIN_NOT_INSTALLED')
    expect(pointer).toHaveTextContent('This build cannot install a Studio draft yet.')
  })

  // Pins: a stored timestamp that cannot be read rendering as a broken date.
  it('renders an unreadable updated time as unknown time', async () => {
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({
          ok: true as const,
          data: { plugins: [plugin({ updatedAt: 8_640_000_000_000_001 })] },
        })),
      }),
    )
    render(<StudioView />)

    expect(await screen.findByText('unknown time')).toBeInTheDocument()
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

  // Pins: a rejected bridge call leaking an exception instead of the typed envelope error.
  it('turns a rejected list call into the typed bridge error and Retry recovers', async () => {
    const desk = bridge({
      listStudioPlugins: vi
        .fn()
        .mockRejectedValueOnce(new Error('ipc gone'))
        .mockResolvedValue({ ok: true, data: { plugins: [] } }),
    })
    install(desk)
    render(<StudioView />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-error-code', 'INTERNAL')
    expect(alert).toHaveTextContent('The main process did not respond.')

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(desk.listStudioPlugins).toHaveBeenCalledTimes(2))
    expect(await screen.findByText(/Nothing is authored here yet/)).toBeInTheDocument()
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

  // Pins: Keep plugin dropping the confirm's focus, or a delete failure shown without its code.
  it('keeps the plugin on request and shows delete errors inline', async () => {
    const desk = bridge({
      listStudioPlugins: vi.fn(async () => ({ ok: true as const, data: { plugins: [plugin()] } })),
      deleteStudioPlugin: vi
        .fn()
        .mockResolvedValueOnce({
          ok: false as const,
          error: {
            code: 'STUDIO_REVISION_CONFLICT',
            message: 'The record is at revision 4, not 2.',
          },
        })
        .mockRejectedValueOnce(new Error('ipc gone')),
    })
    install(desk)
    render(<StudioView />)

    const remove = await screen.findByRole('button', { name: 'Delete' })
    fireEvent.click(remove)
    fireEvent.click(screen.getByRole('button', { name: 'Keep plugin' }))
    expect(screen.queryByText(/Delete 'my-plugin'\?/)).toBeNull()
    expect(remove).toHaveFocus()

    fireEvent.click(remove)
    fireEvent.click(screen.getByRole('button', { name: 'Delete plugin' }))
    const error = await screen.findByText('The record is at revision 4, not 2.')
    expect(error).toHaveAttribute('data-error-code', 'STUDIO_REVISION_CONFLICT')

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete plugin' }))
    expect(await screen.findByText('The main process did not respond.')).toHaveAttribute(
      'data-error-code',
      'INTERNAL',
    )
  })

  // Pins: a run failure rendered as a raw error, Escape not clearing it, or focus lost.
  it('shows a typed run error and Escape clears it back to the row button', async () => {
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({
          ok: true as const,
          data: { plugins: [plugin()] },
        })),
        runPlugin: vi.fn(async () => ({
          ok: false as const,
          error: { code: 'PLUGIN_INELIGIBLE', message: 'That plugin is not eligible.' },
        })),
      }),
    )
    render(<StudioView />)

    const runButton = await screen.findByRole('button', { name: 'Run in desk' })
    fireEvent.click(runButton)
    const error = await screen.findByText('That plugin is not eligible.')
    expect(error).toHaveAttribute('data-error-code', 'PLUGIN_INELIGIBLE')

    fireEvent.keyDown(error, { key: 'Escape' })

    expect(screen.queryByText('That plugin is not eligible.')).toBeNull()
    expect(runButton).toHaveFocus()
  })

  // Pins: a rejected run leaking its exception instead of the typed bridge error.
  it('turns a rejected run into the typed bridge error', async () => {
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({
          ok: true as const,
          data: { plugins: [plugin()] },
        })),
        runPlugin: vi.fn().mockRejectedValue(new Error('ipc gone')),
      }),
    )
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Run in desk' }))

    expect(await screen.findByRole('alert')).toHaveAttribute('data-error-code', 'INTERNAL')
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

  // Pins: the editor being a dead end, or Back to plugins losing focus on its list action.
  it.each([
    ['empty list', null, 'Start a plugin'],
    ['existing row', plugin(), 'Edit'],
  ] as const)(
    'opens the editor from the %s and returns focus on Back to plugins',
    async (_name, row, action) => {
      install(
        bridge({
          listStudioPlugins: vi.fn(async () => ({
            ok: true as const,
            data: { plugins: row === null ? [] : [row] },
          })),
        }),
      )
      render(<StudioView />)

      fireEvent.click(await screen.findByRole('button', { name: action }))
      expect(screen.getByRole('region', { name: 'Plugin editor' })).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Back to plugins' }))

      expect(screen.getByRole('button', { name: action })).toHaveFocus()
    },
  )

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

  // Pins: a saved plugin turning the screen into an edit-only list.
  it('offers New plugin next to a populated list and opens a blank editor', async () => {
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({
          ok: true as const,
          data: { plugins: [plugin()] },
        })),
      }),
    )
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'New plugin' }))

    const editor = screen.getByRole('region', { name: 'Plugin editor' })
    expect(within(editor).getByLabelText('Id')).toHaveValue('')
    expect(within(editor).getByLabelText('Name')).toHaveValue('')

    fireEvent.click(within(editor).getByRole('button', { name: 'Back to plugins' }))
    expect(screen.getByRole('button', { name: 'New plugin' })).toHaveFocus()
  })

  // Pins: Back (or a rail move) silently dropping a draft, or the row not marking it.
  it('keeps an unsaved draft across Back, marks it, and restores it on reopen', async () => {
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({
          ok: true as const,
          data: { plugins: [plugin()] },
        })),
      }),
    )
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Draft name' } })
    fireEvent.click(screen.getByRole('button', { name: 'Back to plugins' }))

    expect(await screen.findByText(/Unsaved edits/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByLabelText('Name')).toHaveValue('Draft name')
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

  // Pins: a delete conflict retrying the same stale revision forever.
  it('reloads the list after a delete conflict, and Refresh reads it again', async () => {
    const desk = bridge({
      listStudioPlugins: vi.fn(async () => ({
        ok: true as const,
        data: { plugins: [plugin({ revision: 4 })] },
      })),
      deleteStudioPlugin: vi.fn(async () => ({
        ok: false as const,
        error: {
          code: 'STUDIO_REVISION_CONFLICT',
          message: 'The record is at revision 4, not 2.',
        },
      })),
    })
    install(desk)
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete plugin' }))

    expect(await screen.findByText('The record is at revision 4, not 2.')).toBeInTheDocument()
    await waitFor(() => expect(desk.listStudioPlugins).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh plugins' }))
    await waitFor(() => expect(desk.listStudioPlugins).toHaveBeenCalledTimes(3))
  })

  // Pins: a delete of a row that is already gone leaving it on screen and the confirm open.
  it('treats a delete of a missing row as already removed', async () => {
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({
          ok: true as const,
          data: { plugins: [plugin()] },
        })),
        deleteStudioPlugin: vi.fn(async () => ({
          ok: false as const,
          error: { code: 'STUDIO_NOT_FOUND', message: 'No Studio plugin has that id.' },
        })),
      }),
    )
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete plugin' }))

    expect(await screen.findByText("'my-plugin' was already removed.")).toBeInTheDocument()
    expect(screen.queryByText('My plugin')).toBeNull()
    expect(screen.queryByText(/Delete 'my-plugin'\?/)).toBeNull()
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

  // Pins: a delete confirm with no relationship to its button, or focus falling to the body.
  it('expands the labelled delete confirm and moves focus after a delete', async () => {
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({
          ok: true as const,
          data: { plugins: [plugin()] },
        })),
        deleteStudioPlugin: vi.fn(async () => ({
          ok: true as const,
          data: { id: 'my-plugin', deleted: true as const },
        })),
      }),
    )
    render(<StudioView />)

    const remove = await screen.findByRole('button', { name: 'Delete' })
    expect(remove).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(remove)
    expect(remove).toHaveAttribute('aria-expanded', 'true')

    const confirm = screen.getByRole('group', { name: 'Delete My plugin' })
    expect(remove).toHaveAttribute('aria-controls', confirm.id)
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete plugin' }))

    await waitFor(() => expect(screen.queryByText('My plugin')).toBeNull())
    expect(screen.getByRole('heading', { name: 'Your plugins' })).toHaveFocus()
  })

  // Pins: a changelog-only draft being dropped when the editor closes.
  it('restores a changelog-only draft after Back', async () => {
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({
          ok: true as const,
          data: { plugins: [plugin()] },
        })),
      }),
    )
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Changelog'), {
      target: { value: 'Only a changelog.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Back to plugins' }))

    expect(await screen.findByText(/Unsaved edits/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByLabelText('Changelog')).toHaveValue('Only a changelog.')
  })

  // Pins: a ticked license grant being dropped when the editor closes.
  it('restores a grant-only draft after Back', async () => {
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({
          ok: true as const,
          data: { plugins: [plugin()] },
        })),
      }),
    )
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.click(screen.getByLabelText(/I grant this desk/))
    fireEvent.click(screen.getByRole('button', { name: 'Back to plugins' }))

    await screen.findByText(/Unsaved edits/)
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByLabelText(/I grant this desk/)).toBeChecked()
  })

  // Pins: the new-plugin sentinel colliding with a plugin whose id really is "new".
  it('keeps a plugin whose id is "new" apart from the new-plugin draft', async () => {
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({
          ok: true as const,
          data: { plugins: [plugin({ id: 'new', name: 'Named new' })] },
        })),
      }),
    )
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Edited saved' } })
    fireEvent.click(screen.getByRole('button', { name: 'Back to plugins' }))

    fireEvent.click(screen.getByRole('button', { name: 'New plugin' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Brand new' } })
    fireEvent.click(screen.getByRole('button', { name: 'Back to plugins' }))
    expect(screen.getByText('Unsaved draft')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByLabelText('Name')).toHaveValue('Edited saved')
    fireEvent.click(screen.getByRole('button', { name: 'Back to plugins' }))

    fireEvent.click(screen.getByRole('button', { name: 'New plugin' }))
    expect(screen.getByLabelText('Name')).toHaveValue('Brand new')
  })

  // Pins: a deleted row leaving its unsaved draft behind, unreachable and unmarked.
  it.each([
    ['deletes it', { ok: true as const, data: { id: 'my-plugin', deleted: true as const } }],
    [
      'finds it already gone',
      {
        ok: false as const,
        error: { code: 'STUDIO_NOT_FOUND', message: 'No Studio plugin has that id.' },
      },
    ],
  ])('removes the unsaved draft when the delete %s', async (_name, outcome) => {
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({
          ok: true as const,
          data: { plugins: [plugin()] },
        })),
        deleteStudioPlugin: vi.fn(async () => outcome),
      }),
    )
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Draft name' } })
    fireEvent.click(screen.getByRole('button', { name: 'Back to plugins' }))

    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    expect(screen.getByText(/Its unsaved draft is discarded too/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Delete plugin' }))

    await waitFor(() => expect(hasStudioDraft(pluginDraftKey('my-plugin'))).toBe(false))
  })

  // Pins: a restored draft carrying an old revision and causing a false conflict.
  it('uses the record revision when a restored draft matches the saved fields', async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        data: { plugins: [plugin({ name: 'Original', revision: 2 })] },
      })
      .mockResolvedValue({
        ok: true,
        data: { plugins: [plugin({ name: 'Saved elsewhere', revision: 5 })] },
      })
    install(bridge({ listStudioPlugins: list }))
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Saved elsewhere' } })
    fireEvent.click(screen.getByRole('button', { name: 'Back to plugins' }))
    await waitFor(() => expect(screen.getByText(/revision 5/)).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))

    expect(screen.getByText('Revision 5')).toBeInTheDocument()
    expect(hasStudioDraft(pluginDraftKey('my-plugin'))).toBe(false)
  })

  // Pins: the empty state claiming nothing is authored while a new draft waits.
  it('marks the new-plugin slot and makes the empty copy true', async () => {
    install(bridge())
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Start a plugin' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'A new idea' } })
    fireEvent.click(screen.getByRole('button', { name: 'Back to plugins' }))

    expect(await screen.findByText(/Nothing is saved here yet/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Continue draft' }))

    expect(screen.getByLabelText('Name')).toHaveValue('A new idea')
  })

  // Pins: a refusal reason lost on a rail switch, or the window closing over it.
  it('keeps a refusal reason across an unmount and guards the window', async () => {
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

  // Pins: a run result outliving the row data a refresh replaced.
  it('clears a run output when the list is refreshed', async () => {
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({
          ok: true as const,
          data: { plugins: [plugin()] },
        })),
        runPlugin: vi.fn(async () => ({
          ok: true as const,
          data: runResult({ elements: [{ kind: 'text', text: 'Run output' }] }),
        })),
      }),
    )
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Run in desk' }))
    expect(await screen.findByText('Run output')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Refresh plugins' }))

    await waitFor(() => expect(screen.queryByText('Run output')).toBeNull())
  })

  // Pins: a saved new plugin leaving a ghost draft in the new-plugin slot.
  it('does not leave a ghost new-plugin draft after saving one with publish inputs', async () => {
    let rows: StudioPlugin[] = []
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({ ok: true as const, data: { plugins: rows } })),
        createStudioPlugin: vi.fn(async () => {
          rows = [plugin({ revision: 1 })]
          return { ok: true as const, data: { plugin: rows[0] } }
        }),
      }),
    )
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Start a plugin' }))
    for (const [label, value] of [
      ['Id', 'my-plugin'],
      ['Name', 'My plugin'],
      ['Category', 'reference'],
      ['Icon', 'plugin'],
    ] as const) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } })
    }
    fireEvent.change(screen.getByLabelText('Changelog'), {
      target: { value: 'First release.' },
    })
    fireEvent.click(screen.getByLabelText(/I grant this desk/))
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))
    await screen.findByText('Saved as revision 1.')
    fireEvent.click(screen.getByRole('button', { name: 'Back to plugins' }))
    await screen.findByText('My plugin')

    expect(hasStudioDraft(NEW_DRAFT_KEY)).toBe(false)
    expect(screen.queryByText('Unsaved draft')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'New plugin' }))
    expect(screen.getByLabelText('Id')).toHaveValue('')
    expect(screen.getByLabelText('Changelog')).toHaveValue('')
  })

  // Pins: the rail staying live during a Studio write, whose outcome is then lost.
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

  // Pins: a delete-conflict reload that no longer lists the row leaving its draft orphaned.
  it('removes the draft when a delete-conflict reload no longer lists the row', async () => {
    let rows: StudioPlugin[] = [plugin()]
    install(
      bridge({
        listStudioPlugins: vi.fn(async () => ({ ok: true as const, data: { plugins: rows } })),
        deleteStudioPlugin: vi.fn(async () => {
          rows = []
          return {
            ok: false as const,
            error: { code: 'STUDIO_REVISION_CONFLICT', message: 'The record moved.' },
          }
        }),
      }),
    )
    render(<StudioView />)

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Draft name' } })
    fireEvent.click(screen.getByRole('button', { name: 'Back to plugins' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete plugin' }))

    await waitFor(() => expect(hasStudioDraft(pluginDraftKey('my-plugin'))).toBe(false))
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
})
