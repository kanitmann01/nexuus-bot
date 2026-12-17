// The Studio editor's checks and error routing, each test naming the regression
// it pins. The bridge is mocked: what matters is what the form does before and
// after a call, not the store.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcError } from '../../shared/ipc-contract'
import type { StudioPlugin, StudioPublication } from '../../shared/studio'
import { StudioEditor } from './studio-form'
import { resetStudioDrafts } from './studio-shared'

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
  pendingId: 'pub-9',
  submission: plugin(),
  status: 'pending-review',
  changelog: 'First release.',
  validation: { ok: true, failures: [] },
  licenseGrant: true,
  revision: 1,
  createdAt: 1,
  decidedAt: null,
  decisionReason: null,
  ...overrides,
})

const bridge = (overrides: Record<string, unknown> = {}) => ({
  getStudioPlugin: vi.fn(),
  createStudioPlugin: vi.fn(async (_request: { readonly draft: { readonly tags: string[] } }) => ({
    ok: true as const,
    data: { plugin: plugin({ revision: 1 }) },
  })),
  updateStudioPlugin: vi.fn(async () => ({
    ok: true as const,
    data: { plugin: plugin({ revision: 3 }) },
  })),
  publishStudioPlugin: vi.fn(),
  ...overrides,
})

const editor = (desk: ReturnType<typeof bridge>, initial: StudioPlugin | null = null) => {
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  const onClose = vi.fn()
  const onSaved = vi.fn()
  const onPublished = vi.fn()
  const view = render(
    <StudioEditor
      plugin={initial}
      originId="studio-start"
      onClose={onClose}
      onSaved={onSaved}
      onPublished={onPublished}
    />,
  )
  return { onClose, onSaved, onPublished, view }
}

beforeEach(() => resetStudioDrafts())

const fillValid = (): void => {
  for (const [label, value] of [
    ['Id', 'my-plugin'],
    ['Name', 'My plugin'],
    ['Version', '0.1.0'],
    ['Summary', 'A plugin.'],
    ['Category', 'reference'],
    ['Tags (comma separated)', 'desk'],
    ['Icon', 'plugin'],
    ['License', 'MIT'],
  ] as const) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  }
}

describe('StudioEditor', () => {
  // Pins: invalid fields being sent, or the error being shown away from its field.
  it('shows each field error beside its field with aria-invalid and sends nothing while invalid', () => {
    const desk = bridge()
    editor(desk)

    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))

    const id = screen.getByLabelText('Id')
    expect(id).toHaveAttribute('aria-invalid', 'true')
    expect(id).toHaveAttribute('aria-describedby', 'studio-id-error')
    expect(document.getElementById('studio-id-error')).toHaveAttribute('role', 'alert')
    expect(desk.createStudioPlugin).not.toHaveBeenCalled()
    expect(desk.updateStudioPlugin).not.toHaveBeenCalled()
  })

  // Pins: a duplicate id shown only as a generic save-row error.
  it('lands a duplicate id under the id field', async () => {
    const desk = bridge({
      createStudioPlugin: vi.fn(async () => ({
        ok: false as const,
        error: {
          code: 'STUDIO_DUPLICATE_ID',
          message: 'A Studio plugin with that id already exists.',
        },
      })),
    })
    editor(desk)
    fillValid()

    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))

    const error = await screen.findByText('A Studio plugin with that id already exists.')
    expect(error).toHaveAttribute('data-error-code', 'STUDIO_DUPLICATE_ID')
    expect(screen.getByLabelText('Id').closest('div')).toContainElement(error)
    expect(screen.getByLabelText('Id')).toHaveAttribute('aria-invalid', 'true')
  })

  // Pins: discard leaving the duplicate-id field error for the abandoned draft on screen.
  it('clears a duplicate-id error when the draft is discarded through the typed confirm', async () => {
    const desk = bridge({
      createStudioPlugin: vi.fn(async () => ({
        ok: false as const,
        error: {
          code: 'STUDIO_DUPLICATE_ID',
          message: 'A Studio plugin with that id already exists.',
        },
      })),
    })
    editor(desk)
    fillValid()
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))
    expect(
      await screen.findByText('A Studio plugin with that id already exists.'),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Id')).toHaveAttribute('aria-invalid', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }))
    fireEvent.change(screen.getByLabelText('Type "discard" to confirm'), {
      target: { value: 'discard' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Discard edits' }))

    expect(screen.queryByText('A Studio plugin with that id already exists.')).toBeNull()
    expect(screen.getByLabelText('Id')).toHaveAttribute('aria-invalid', 'false')
    expect(screen.getByLabelText('Id')).toHaveValue('')
  })

  // Pins: discard leaving a bridge save failure alert for the abandoned draft on screen.
  it('clears a bridge save failure when the draft is discarded through the typed confirm', async () => {
    const desk = bridge({
      createStudioPlugin: vi.fn().mockRejectedValue(new Error('ipc gone')),
    })
    editor(desk)
    fillValid()
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))

    const alert = await screen.findByText('The main process did not respond.')
    expect(alert).toHaveAttribute('data-error-code', 'INTERNAL')

    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }))
    fireEvent.change(screen.getByLabelText('Type "discard" to confirm'), {
      target: { value: 'discard' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Discard edits' }))

    expect(screen.queryByText('The main process did not respond.')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  // Pins: a stale revision silently overwriting, or discard refetching nothing.
  it('offers discard and keep on a stale revision, and discard refetches the plugin', async () => {
    const desk = bridge({
      updateStudioPlugin: vi.fn(async () => ({
        ok: false as const,
        error: {
          code: 'STUDIO_REVISION_CONFLICT',
          message: 'The record "my-plugin" is at revision 5, not 2; reload it before writing.',
        },
      })),
      getStudioPlugin: vi.fn(async () => ({
        ok: true as const,
        data: { plugin: plugin({ name: 'Fresh name', revision: 5 }) },
      })),
    })
    editor(desk, plugin())
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Edited name' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))
    expect(await screen.findByText(/at revision 5, not 2/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(screen.queryByText(/at revision 5, not 2/)).toBeNull()
    expect(screen.getByLabelText('Name')).toHaveValue('Edited name')

    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Discard edits and reload' }))
    fireEvent.change(screen.getByLabelText('Type "discard" to confirm'), {
      target: { value: 'discard' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Reload plugin' }))

    await waitFor(() => expect(desk.getStudioPlugin).toHaveBeenCalledWith({ id: 'my-plugin' }))
    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Fresh name'))
    expect(screen.getByText('Revision 5')).toBeInTheDocument()
  })

  // Pins: Escape leaving the typed confirm open or dropping the keyboard's place.
  it('Escape closes the discard confirm and returns focus to its button', async () => {
    const desk = bridge({
      updateStudioPlugin: vi.fn(async () => ({
        ok: false as const,
        error: { code: 'STUDIO_REVISION_CONFLICT', message: 'The record is stale.' },
      })),
    })
    editor(desk, plugin())
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Discard edits and reload' }))
    const confirm = screen.getByLabelText('Type "discard" to confirm')

    fireEvent.keyDown(confirm, { key: 'Escape' })

    expect(screen.queryByLabelText('Type "discard" to confirm')).toBeNull()
    expect(screen.getByRole('button', { name: 'Discard edits and reload' })).toHaveFocus()
  })

  // Pins: publish reachable with a failing check, no changelog or no license grant.
  it('keeps Publish for review disabled until the checks pass, a changelog exists and the grant is ticked', () => {
    editor(bridge(), plugin())
    const publish = (): HTMLElement => screen.getByRole('button', { name: 'Publish for review' })

    expect(publish()).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Changelog'), {
      target: { value: 'First release.' },
    })
    fireEvent.click(screen.getByLabelText(/I grant this desk/))
    expect(publish()).toBeEnabled()

    fireEvent.change(screen.getByLabelText('Version'), { target: { value: 'not-semver' } })
    expect(publish()).toBeDisabled()
    expect(screen.getByText(/semver version/)).toBeInTheDocument()
  })

  // Pins: a publish success that says nothing, or one that claims a catalog already changed.
  it('names the pending submission and what happens next after publishing', async () => {
    const desk = bridge({
      publishStudioPlugin: vi.fn(async () => ({
        ok: true as const,
        data: { publication: publication() },
      })),
    })
    const { onPublished } = editor(desk, plugin())
    fireEvent.change(screen.getByLabelText('Changelog'), {
      target: { value: 'First release.' },
    })
    fireEvent.click(screen.getByLabelText(/I grant this desk/))

    fireEvent.click(screen.getByRole('button', { name: 'Publish for review' }))

    const notice = await screen.findByText(/Submitted as pub-9/)
    expect(notice).toHaveAttribute('role', 'status')
    expect(notice).toHaveTextContent('Submitted as pub-9.')
    expect(notice).toHaveTextContent(
      'A reviewer decides before it reaches any catalog. This desk keeps its authored copy.',
    )
    expect(desk.publishStudioPlugin).toHaveBeenCalledWith({
      id: 'my-plugin',
      revision: 2,
      changelog: 'First release.',
      licenseGrant: true,
      validation: { ok: true, failures: [] },
    })
    expect(onPublished).toHaveBeenCalledTimes(1)
  })

  // Pins: a malformed JSON document reaching the draft, or an array passing as an object.
  it('pre-checks a JSON textarea for a parse error and for being an object', () => {
    editor(bridge(), plugin())
    const manifest = screen.getByLabelText('Manifest (JSON)')

    fireEvent.change(manifest, { target: { value: '{ nope' } })
    expect(screen.getAllByText(/Manifest is not valid JSON/).length).toBeGreaterThan(0)

    fireEvent.change(manifest, { target: { value: '[1, 2]' } })
    expect(screen.getAllByText(/Manifest must be a JSON object/).length).toBeGreaterThan(0)
  })

  // Pins: tags kept as raw text, empty tags sent, or the ninth or over-long tag passing silently.
  it('splits, trims and drops empty tags, and tells the tag count and tag length limits apart', async () => {
    const desk = bridge()
    editor(desk)
    fillValid()
    const tags = screen.getByLabelText('Tags (comma separated)')
    const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))

    fireEvent.change(tags, {
      target: { value: 'one,two,three,four,five,six,seven,eight,nine' },
    })
    save()
    expect(screen.getAllByText(/Use at most 8 tags/).length).toBeGreaterThan(0)
    expect(desk.createStudioPlugin).not.toHaveBeenCalled()

    fireEvent.change(tags, { target: { value: 'a'.repeat(25) } })
    save()
    expect(screen.getAllByText(/Keep each tag to 24 characters/).length).toBeGreaterThan(0)
    expect(desk.createStudioPlugin).not.toHaveBeenCalled()

    fireEvent.change(tags, { target: { value: ' a, , b ,, c ' } })
    save()
    await waitFor(() => expect(desk.createStudioPlugin).toHaveBeenCalled())
    expect(desk.createStudioPlugin.mock.calls[0]?.[0]).toMatchObject({
      draft: { tags: ['a', 'b', 'c'] },
    })
  })

  // Pins: the summary counter drifting from the 120 character contract, or counting untrimmed text.
  it('counts the trimmed summary against its 120 character limit', () => {
    editor(bridge())
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'abc   ' } })
    expect(screen.getByText('3/120')).toBeInTheDocument()
    expect(screen.getByLabelText('Summary')).toHaveAttribute(
      'aria-describedby',
      'studio-summary-count',
    )
  })

  // Pins: an error appearing before the person left the field, or never after leaving it.
  it('shows a field error only after that field is left', () => {
    editor(bridge())
    const textLabels = [
      'Id',
      'Name',
      'Version',
      'Summary',
      'Category',
      'Tags (comma separated)',
      'Icon',
      'License',
    ] as const

    for (const label of textLabels) {
      const field = screen.getByLabelText(label)
      if (label === 'Version' || label === 'License') {
        fireEvent.change(field, { target: { value: '' } })
      }
      if (label === 'Summary') fireEvent.change(field, { target: { value: 'x'.repeat(121) } })
      if (label === 'Tags (comma separated)') {
        fireEvent.change(field, {
          target: { value: 'one,two,three,four,five,six,seven,eight,nine' },
        })
      }
      expect(field, label).toHaveAttribute('aria-invalid', 'false')
      fireEvent.blur(field)
      expect(field, label).toHaveAttribute('aria-invalid', 'true')
    }

    for (const label of ['Manifest (JSON)', 'Widget UI (JSON)', 'Sample (JSON)'] as const) {
      const field = screen.getByLabelText(label)
      fireEvent.change(field, { target: { value: '{ nope' } })
      expect(field, label).toHaveAttribute('aria-invalid', 'false')
      fireEvent.blur(field)
      expect(field, label).toHaveAttribute('aria-invalid', 'true')
    }
  })

  // Pins: an update sending revision 1 (a blind write) or a stale row revision.
  it('saves an existing plugin as an update with its revision and reports the new one', async () => {
    const desk = bridge()
    const { onSaved } = editor(desk, plugin())
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))

    await waitFor(() =>
      expect(desk.updateStudioPlugin).toHaveBeenCalledWith(
        expect.objectContaining({
          revision: 2,
          draft: expect.objectContaining({ name: 'Renamed' }),
        }),
      ),
    )
    expect(await screen.findByText('Saved as revision 3.')).toBeInTheDocument()
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(desk.createStudioPlugin).not.toHaveBeenCalled()
  })

  // Pins: a rejected save leaking an exception or leaving the save row silent.
  it('shows a rejected save as the typed bridge error', async () => {
    const desk = bridge({
      createStudioPlugin: vi.fn().mockRejectedValue(new Error('ipc gone')),
    })
    editor(desk)
    fillValid()

    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))

    const error = await screen.findByText('The main process did not respond.')
    expect(error).toHaveAttribute('data-error-code', 'INTERNAL')
  })

  // Pins: a failed reload closing the stale banner, or its rejection going unreported.
  it('reports a failed reload without closing the stale banner', async () => {
    const desk = bridge({
      updateStudioPlugin: vi.fn(async () => ({
        ok: false as const,
        error: { code: 'STUDIO_REVISION_CONFLICT', message: 'The record is stale.' },
      })),
      getStudioPlugin: vi
        .fn()
        .mockResolvedValueOnce({
          ok: false as const,
          error: { code: 'STUDIO_NOT_FOUND', message: 'No Studio plugin has that id.' },
        })
        .mockRejectedValueOnce(new Error('ipc gone')),
    })
    editor(desk, plugin())
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Discard edits and reload' }))
    fireEvent.change(screen.getByLabelText('Type "discard" to confirm'), {
      target: { value: 'discard' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Reload plugin' }))
    expect(await screen.findByText('No Studio plugin has that id.')).toHaveAttribute(
      'data-error-code',
      'STUDIO_NOT_FOUND',
    )
    expect(screen.getByText('The record is stale.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Reload plugin' }))
    expect(await screen.findByText('The main process did not respond.')).toBeInTheDocument()
  })

  // Pins: a publish conflict shown as a plain error, or another publish failure losing its code.
  it('routes a publish conflict to the stale banner and another failure to its own code', async () => {
    const publish = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        error: {
          code: 'STUDIO_REVISION_CONFLICT',
          message: 'The record is at revision 4.',
        },
      })
      .mockResolvedValueOnce({
        ok: false as const,
        error: {
          code: 'STUDIO_VALIDATION_FAILED',
          message: 'The plugin did not pass validation.',
        },
      })
    editor(bridge({ publishStudioPlugin: publish }), plugin())
    fireEvent.change(screen.getByLabelText('Changelog'), {
      target: { value: 'First release.' },
    })
    fireEvent.click(screen.getByLabelText(/I grant this desk/))

    fireEvent.click(screen.getByRole('button', { name: 'Publish for review' }))
    expect(await screen.findByText('The record is at revision 4.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))

    fireEvent.click(screen.getByRole('button', { name: 'Publish for review' }))
    expect(await screen.findByText('The plugin did not pass validation.')).toHaveAttribute(
      'data-error-code',
      'STUDIO_VALIDATION_FAILED',
    )
  })

  // Pins: Back to plugins returning focus nowhere, or the wrong row after a create.
  it.each([
    ['an existing plugin', plugin(), 'studio-edit-my-plugin'],
    ['a new plugin', null, 'studio-start'],
  ] as const)('leaves %s with the focus id of its list action', (_name, initial, focusId) => {
    const { onClose } = editor(bridge(), initial)
    fireEvent.click(screen.getByRole('button', { name: 'Back to plugins' }))
    expect(onClose).toHaveBeenCalledWith(focusId)
  })

  // Pins: Publish queuing the last saved content while the form shows newer edits.
  it('keeps Publish disabled with its hint while the draft has unsaved edits', async () => {
    editor(bridge(), plugin())
    const publish = (): HTMLElement => screen.getByRole('button', { name: 'Publish for review' })
    fireEvent.change(screen.getByLabelText('Changelog'), {
      target: { value: 'First release.' },
    })
    fireEvent.click(screen.getByLabelText(/I grant this desk/))
    expect(publish()).toBeEnabled()

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Edited name' } })

    expect(publish()).toBeDisabled()
    expect(screen.getByText('Save your changes before publishing.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))

    await waitFor(() => expect(publish()).toBeEnabled())
    expect(screen.queryByText('Save your changes before publishing.')).toBeNull()
  })

  // Pins: Discard draft clearing edits without the typed confirm, or not at all.
  it('discards a draft only through the typed confirm', () => {
    editor(bridge(), plugin())
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Edited name' } })
    fireEvent.change(screen.getByLabelText('Changelog'), {
      target: { value: 'Only a changelog.' },
    })
    fireEvent.click(screen.getByLabelText(/I grant this desk/))

    const opener = screen.getByRole('button', { name: 'Discard draft' })
    fireEvent.click(opener)
    expect(screen.getByLabelText('Name')).toHaveValue('Edited name')
    expect(opener).toHaveAttribute('aria-expanded', 'true')
    expect(opener).toHaveAttribute('aria-controls', 'studio-confirm-discard')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByLabelText('Type "discard" to confirm')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }))
    fireEvent.change(screen.getByLabelText('Type "discard" to confirm'), {
      target: { value: 'discard' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Discard edits' }))

    expect(screen.getByLabelText('Name')).toHaveValue('My plugin')
    expect(screen.getByLabelText('Changelog')).toHaveValue('')
    expect(screen.getByLabelText(/I grant this desk/)).not.toBeChecked()
    expect(screen.getByLabelText('Name')).toHaveFocus()
    expect(screen.queryByLabelText('Type "discard" to confirm')).toBeNull()
  })

  // Pins: a stale banner that is silent and unfocused, or cleared by a save that failed.
  it('announces the stale revision with its code, focuses it, and keeps it after a failed save', async () => {
    editor(
      bridge({
        updateStudioPlugin: vi.fn(async () => ({
          ok: false as const,
          error: { code: 'STUDIO_REVISION_CONFLICT', message: 'The record is stale.' },
        })),
      }),
      plugin(),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))

    const banner = await screen.findByText('The record is stale.')
    expect(banner).toHaveAttribute('role', 'alert')
    expect(banner).toHaveAttribute('data-error-code', 'STUDIO_REVISION_CONFLICT')
    await waitFor(() => expect(banner).toHaveFocus())

    fireEvent.change(screen.getByLabelText('Version'), { target: { value: 'not-semver' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))
    expect(screen.getByText('The record is stale.')).toBeInTheDocument()
  })

  // Pins: an over-long changelog reaching main as a generic INVALID_PAYLOAD.
  it('blocks a changelog past 4000 characters with a specific message', () => {
    const desk = bridge()
    editor(desk, plugin())
    fireEvent.change(screen.getByLabelText('Changelog'), {
      target: { value: 'x'.repeat(4001) },
    })
    fireEvent.click(screen.getByLabelText(/I grant this desk/))

    expect(screen.getByText('Keep the changelog to 4000 characters.')).toBeInTheDocument()
    expect(screen.getByText('4001/4000')).toBeInTheDocument()
    expect(screen.getByLabelText('Changelog')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Changelog')).toHaveAttribute(
      'aria-describedby',
      'studio-changelog-count studio-changelog-error',
    )
    expect(screen.getByRole('button', { name: 'Publish for review' })).toBeDisabled()
    expect(desk.publishStudioPlugin).not.toHaveBeenCalled()
  })

  // Pins: a second click landing while a save is in flight, or inputs staying live and being overwritten.
  it('disables the editor while a save is in flight and restores it on failure', async () => {
    let settle: ((value: { ok: false; error: IpcError }) => void) | undefined
    const pending = new Promise<{ ok: false; error: IpcError }>((resolve) => {
      settle = resolve
    })
    const desk = bridge({ updateStudioPlugin: vi.fn(() => pending) })
    editor(desk, plugin())
    const name = screen.getByLabelText('Name')
    fireEvent.change(name, { target: { value: 'Typed during save' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))

    expect(screen.getByRole('status')).toHaveTextContent('Saving the plugin…')
    expect(name).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))
    expect(desk.updateStudioPlugin).toHaveBeenCalledTimes(1)

    await act(async () =>
      settle?.({
        ok: false,
        error: { code: 'STUDIO_REVISION_CONFLICT', message: 'The record is stale.' },
      }),
    )

    expect(name).toBeEnabled()
    expect(name).toHaveValue('Typed during save')
    expect(screen.queryByText('Saving the plugin…')).toBeNull()
  })

  // Pins: a server field error outliving the value it refused.
  it('clears a field error when that field changes to a valid value', async () => {
    const desk = bridge({
      createStudioPlugin: vi.fn(async () => ({
        ok: false as const,
        error: {
          code: 'STUDIO_DUPLICATE_ID',
          message: 'A Studio plugin with that id already exists.',
        },
      })),
    })
    editor(desk)
    fillValid()
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))
    expect(
      await screen.findByText('A Studio plugin with that id already exists.'),
    ).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Id'), { target: { value: 'another-id' } })

    expect(screen.queryByText('A Studio plugin with that id already exists.')).toBeNull()
  })

  // Pins: Cancel unmounting the confirm and dropping focus to the body.
  it('returns focus to the confirm opener on Cancel', async () => {
    editor(
      bridge({
        updateStudioPlugin: vi.fn(async () => ({
          ok: false as const,
          error: { code: 'STUDIO_REVISION_CONFLICT', message: 'The record is stale.' },
        })),
      }),
      plugin(),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Discard edits and reload' }))
    const opener = screen.getByRole('button', { name: 'Discard edits and reload' })
    expect(opener).toHaveAttribute('aria-expanded', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByLabelText('Type "discard" to confirm')).toBeNull()
    expect(opener).toHaveFocus()
  })

  // Pins: Keep editing unmounting the banner with focus on the removed button.
  it('returns focus to the name field after Keep editing', async () => {
    editor(
      bridge({
        updateStudioPlugin: vi.fn(async () => ({
          ok: false as const,
          error: { code: 'STUDIO_REVISION_CONFLICT', message: 'The record is stale.' },
        })),
      }),
      plugin(),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))
    const conflict = await screen.findByText('The record is stale.')
    await waitFor(() => expect(conflict).toHaveFocus())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Keep editing' })).toBeEnabled())

    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))

    expect(screen.getByLabelText('Name')).toHaveFocus()
  })

  // Pins: the editor heading naming the record as it was before a save.
  it('renames the editor heading after a save', async () => {
    const desk = bridge({
      updateStudioPlugin: vi.fn(async () => ({
        ok: true as const,
        data: { plugin: plugin({ name: 'Renamed', revision: 3 }) },
      })),
    })
    editor(desk, plugin())
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))

    expect(await screen.findByRole('heading', { name: 'Edit Renamed' })).toBeInTheDocument()
  })

  // Pins: the restored notice outliving the draft it announced.
  it('clears the restored notice after a successful save', async () => {
    const desk = bridge()
    const first = editor(desk, plugin())
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Draft name' } })
    first.view.unmount()

    editor(desk, plugin())
    expect(screen.getByText('Unsaved draft restored.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))

    await screen.findByText('Saved as revision 3.')
    expect(screen.queryByText('Unsaved draft restored.')).toBeNull()
  })

  // Pins: a publish failure vanishing when the editor unmounts.
  it('shows the last publish failure again after a remount', async () => {
    const desk = bridge({
      publishStudioPlugin: vi.fn(async () => ({
        ok: false as const,
        error: {
          code: 'STUDIO_VALIDATION_FAILED',
          message: 'The plugin did not pass validation.',
        },
      })),
    })
    const first = editor(desk, plugin())
    fireEvent.change(screen.getByLabelText('Changelog'), {
      target: { value: 'First release.' },
    })
    fireEvent.click(screen.getByLabelText(/I grant this desk/))
    fireEvent.click(screen.getByRole('button', { name: 'Publish for review' }))
    await screen.findByText('The plugin did not pass validation.')
    first.view.unmount()

    editor(desk, plugin())

    expect(screen.getByText('The plugin did not pass validation.')).toHaveAttribute(
      'data-error-code',
      'STUDIO_VALIDATION_FAILED',
    )
  })

  // Pins: the stale confirm promising to discard the changelog and grant it keeps.
  it('says the stale reload keeps the changelog and grant', async () => {
    editor(
      bridge({
        updateStudioPlugin: vi.fn(async () => ({
          ok: false as const,
          error: { code: 'STUDIO_REVISION_CONFLICT', message: 'The record is stale.' },
        })),
      }),
      plugin(),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Discard edits and reload' }))

    expect(
      screen.getByText(
        'Reload this plugin from the store? Your plugin field edits will be discarded; the changelog and license grant are kept.',
      ),
    ).toBeInTheDocument()
  })
})
