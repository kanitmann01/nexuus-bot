// The Studio editor's restored-draft and stored-failure behaviour, each test
// naming the regression it pins. It lives beside studio-form.test.tsx because
// that file is at the line cap.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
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
  createStudioPlugin: vi.fn(),
  updateStudioPlugin: vi.fn(),
  publishStudioPlugin: vi.fn(),
  ...overrides,
})

const editor = (desk: ReturnType<typeof bridge>) => {
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  const view = render(
    <StudioEditor
      plugin={plugin()}
      originId="studio-edit-my-plugin"
      onClose={vi.fn()}
      onSaved={vi.fn()}
      onPublished={vi.fn()}
    />,
  )
  return { view }
}

/** Leave one unsaved draft behind, then remount so it is restored. */
const remountWithDraft = (desk: ReturnType<typeof bridge>): void => {
  const first = editor(desk)
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Draft name' } })
  first.view.unmount()
  editor(desk)
}

const typeDiscard = (): void => {
  fireEvent.change(screen.getByLabelText('Type "discard" to confirm'), {
    target: { value: 'discard' },
  })
}

beforeEach(() => resetStudioDrafts())

describe('StudioEditor drafts', () => {
  // Pins: the disabled group inside the editor region having no accessible name.
  it('names the plugin fields group', () => {
    editor(bridge())
    expect(screen.getByRole('group', { name: 'Plugin fields' })).toBeInTheDocument()
  })

  // Pins: the restored notice outliving the draft it announced on discard.
  it('clears the restored notice on a discard', () => {
    const desk = bridge()
    remountWithDraft(desk)
    expect(screen.getByText('Unsaved draft restored.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }))
    typeDiscard()
    fireEvent.click(screen.getByRole('button', { name: 'Discard edits' }))

    expect(screen.queryByText('Unsaved draft restored.')).toBeNull()
  })

  // Pins: the restored notice outliving the draft it announced on publish.
  it('clears the restored notice on a successful publish', async () => {
    const desk = bridge({
      publishStudioPlugin: vi.fn(async () => ({
        ok: true as const,
        data: { publication: publication() },
      })),
    })
    // A changelog-only draft: the plugin fields stay clean, so Publish is open.
    const first = editor(desk)
    fireEvent.change(screen.getByLabelText('Changelog'), {
      target: { value: 'First release.' },
    })
    first.view.unmount()
    editor(desk)
    expect(screen.getByText('Unsaved draft restored.')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText(/I grant this desk/))

    fireEvent.click(screen.getByRole('button', { name: 'Publish for review' }))

    await screen.findByText(/Submitted as pub-9/)
    expect(screen.queryByText('Unsaved draft restored.')).toBeNull()
  })

  // Pins: the restored notice outliving the draft it announced on reload.
  it('clears the restored notice on a successful reload', async () => {
    const desk = bridge({
      updateStudioPlugin: vi.fn(async () => ({
        ok: false as const,
        error: { code: 'STUDIO_REVISION_CONFLICT', message: 'The record is stale.' },
      })),
      getStudioPlugin: vi.fn(async () => ({
        ok: true as const,
        data: { plugin: plugin({ revision: 5 }) },
      })),
    })
    remountWithDraft(desk)
    fireEvent.click(screen.getByRole('button', { name: 'Save plugin' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Discard edits and reload' }))
    typeDiscard()

    fireEvent.click(screen.getByRole('button', { name: 'Reload plugin' }))

    await waitFor(() => expect(screen.queryByText('Unsaved draft restored.')).toBeNull())
  })

  // Pins: a publish failure vanishing when the editor unmounts.
  it('shows a stored publish failure on remount and clears it on a successful publish', async () => {
    const publish = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false as const,
        error: {
          code: 'STUDIO_VALIDATION_FAILED',
          message: 'The plugin did not pass validation.',
        },
      })
      .mockResolvedValueOnce({ ok: true as const, data: { publication: publication() } })
    const desk = bridge({ publishStudioPlugin: publish })
    const first = editor(desk)
    fireEvent.change(screen.getByLabelText('Changelog'), {
      target: { value: 'First release.' },
    })
    fireEvent.click(screen.getByLabelText(/I grant this desk/))
    fireEvent.click(screen.getByRole('button', { name: 'Publish for review' }))
    await screen.findByText('The plugin did not pass validation.')
    first.view.unmount()

    editor(desk)
    expect(screen.getByText('The plugin did not pass validation.')).toHaveAttribute(
      'data-error-code',
      'STUDIO_VALIDATION_FAILED',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Publish for review' }))
    await screen.findByText(/Submitted as pub-9/)
    expect(screen.queryByText('The plugin did not pass validation.')).toBeNull()
  })

  // Pins: a stored publish failure outliving the draft it belongs to.
  it('clears a stored publish failure on discard', async () => {
    const desk = bridge({
      publishStudioPlugin: vi.fn(async () => ({
        ok: false as const,
        error: {
          code: 'STUDIO_VALIDATION_FAILED',
          message: 'The plugin did not pass validation.',
        },
      })),
    })
    const first = editor(desk)
    fireEvent.change(screen.getByLabelText('Changelog'), {
      target: { value: 'First release.' },
    })
    fireEvent.click(screen.getByLabelText(/I grant this desk/))
    fireEvent.click(screen.getByRole('button', { name: 'Publish for review' }))
    await screen.findByText('The plugin did not pass validation.')
    first.view.unmount()

    editor(desk)
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }))
    typeDiscard()
    fireEvent.click(screen.getByRole('button', { name: 'Discard edits' }))

    expect(screen.queryByText('The plugin did not pass validation.')).toBeNull()
  })

  // Pins: a revision-conflict publish failure losing its code across a remount.
  it('shows a stored revision-conflict publish failure on remount', async () => {
    const desk = bridge({
      publishStudioPlugin: vi.fn(async () => ({
        ok: false as const,
        error: { code: 'STUDIO_REVISION_CONFLICT', message: 'The record moved.' },
      })),
    })
    const first = editor(desk)
    fireEvent.change(screen.getByLabelText('Changelog'), {
      target: { value: 'First release.' },
    })
    fireEvent.click(screen.getByLabelText(/I grant this desk/))
    fireEvent.click(screen.getByRole('button', { name: 'Publish for review' }))
    await screen.findByText('The record moved.')
    first.view.unmount()

    editor(desk)

    expect(screen.getByText('The record moved.')).toHaveAttribute(
      'data-error-code',
      'STUDIO_REVISION_CONFLICT',
    )
  })
})
