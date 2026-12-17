// @vitest-environment node

import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { resolve } from 'node:path'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '../../shared/ipc-channels'
import type { IpcResult } from '../../shared/ipc-contract'
import type {
  PresentationEdits,
  PresentationEvidence,
  PresentationKind,
} from '../../shared/presentation'
import type { PresentationDeck } from '../../shared/presentation-deck'
import type { EvidenceRead } from './presentation-evidence'
import { bindPresentationOwner, registerPresentationIpc } from './presentation-ipc'
import { createPresentationService } from './presentation-service'

const read = (kind: PresentationKind, title: string): EvidenceRead => {
  const item: PresentationEvidence = {
    id: randomUUID(),
    title,
    fileName: kind === 'calendar' ? 'review.ics' : 'deals.csv',
    locator: 'Record 1',
    sample: kind === 'calendar',
    excerpt: false,
    details:
      kind === 'calendar'
        ? { type: kind, day: 'Tue, Dec 15, 2026', time: '10 AM' }
        : { type: kind, amount: '12500.20', region: 'West', stage: 'Review', close: 'Dec 16' },
  }
  return {
    group: { kind, state: 'ready', available: 1, items: [item] },
    isCurrent: vi.fn(() => true),
  }
}

const noEvidence = (kind: PresentationKind): EvidenceRead => ({
  group: { kind, state: 'missing', available: 0, items: [] },
  isCurrent: () => false,
})

const unwrap = <T>(result: IpcResult<T>): T => {
  if (!result.ok) throw new Error(result.error.code)
  return result.data
}
const refused = (result: IpcResult<unknown>, code: string) =>
  expect(result).toMatchObject({ ok: false, error: { code } })

const revisions: PresentationEdits = {
  title: 'Q4 status',
  context: 'Select what to carry forward.',
  nextStep: 'Agree on whether to prioritize the renewal.',
}
const path = resolve('example.pdf')
const bytes = Buffer.from('%PDF-synthetic')

const fixture = () => {
  const workbook = read('workbook', 'Selected workbook record')
  const calendar = read('calendar', 'Private unselected calendar record')
  const source = vi.fn(async (kind: PresentationKind) =>
    kind === 'workbook' ? workbook : calendar,
  )
  const render = vi.fn(async (_deck: PresentationDeck) => bytes)
  const pick = vi.fn(async (): Promise<string | null> => path)
  const write = vi.fn(async (_path: string, _bytes: Buffer) => {})
  const record = vi.fn()
  const service = createPresentationService({
    read: source,
    renderPdf: render,
    pickDestination: pick,
    writePdf: write,
    activity: { record },
    now: () => 1_766_000_000_000,
  })
  const start = async () => {
    const selection = unwrap(await service.load(1, { kinds: ['workbook', 'calendar'] }))
    const draft = unwrap(
      service.build(1, {
        selectionId: selection.id,
        audience: 'Project leads',
        purpose: 'status',
        title: 'Initial title',
        evidenceIds: [workbook.group.items[0]?.id ?? ''],
      }),
    )
    const approve = () => service.review(1, { draftId: draft.id, edits: revisions, reviewed: true })
    return { selection, draft, approve, request: unwrap(approve()) }
  }
  return { service, workbook, calendar, source, render, pick, write, record, start }
}

describe('presentation selection and review', () => {
  it('cannot render or open Save for a draft, an unchecked review, or another owner', async () => {
    const { service, workbook, render, pick, write } = fixture()
    const selection = unwrap(await service.load(1, { kinds: ['workbook'] }))
    const draft = unwrap(
      service.build(1, {
        selectionId: selection.id,
        evidenceIds: [workbook.group.items[0]?.id ?? ''],
        title: 'Draft',
        purpose: 'decision',
        audience: 'Team',
      }),
    )
    const unchecked = { draftId: draft.id, edits: revisions, reviewed: false } as never
    refused(service.review(1, unchecked), 'PRESENTATION_STALE')
    refused(await service.exportPdf(1, { approvalId: draft.id }), 'PRESENTATION_STALE')
    const approved = unwrap(
      service.review(1, { draftId: draft.id, edits: revisions, reviewed: true }),
    )
    refused(await service.exportPdf(2, approved), 'PRESENTATION_STALE')
    expect(render).not.toHaveBeenCalled()
    expect(pick).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })

  it('freezes only selected evidence, saves only an approved revision, and records no document text or paths', async () => {
    const { service, render, pick, write, record, start, source, calendar } = fixture()
    refused(await service.exportPdf(1, { approvalId: randomUUID() }), 'PRESENTATION_STALE')
    expect(pick).not.toHaveBeenCalled()
    const { draft, request } = await start()
    vi.mocked(calendar.isCurrent).mockReturnValue(false)
    expect(source.mock.calls.map(([kind]) => kind)).toEqual(['workbook', 'calendar'])
    const exportResult = await service.exportPdf(1, request)
    expect(unwrap(exportResult)).toEqual({ saved: true, fileName: 'example.pdf' })
    expect(render.mock.calls[0]?.[0]).toMatchObject({
      title: revisions.title,
      context: revisions.context,
      nextStep: revisions.nextStep,
      audience: 'Project leads',
      sample: false,
      slides: [
        expect.objectContaining({ role: 'opening' }),
        expect.objectContaining({ role: 'workbook' }),
        expect.objectContaining({ role: 'next-step' }),
        expect.objectContaining({
          role: 'sources',
          items: draft.evidence.map((item) => ({ ...item, citation: 1 })),
        }),
      ],
    })
    expect(JSON.stringify(render.mock.calls)).not.toContain(calendar.group.items[0]?.title)
    expect(write).toHaveBeenCalledOnce()
    expect(write).toHaveBeenCalledWith(path, bytes)
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'export', target: 'Presentation PDF', status: 'ok' }),
    )
    expect(JSON.stringify(record.mock.calls)).not.toContain('example.pdf')
    expect(JSON.stringify(record.mock.calls)).not.toContain('Selected workbook record')
    refused(await service.exportPdf(1, request), 'PRESENTATION_STALE')
  })

  it('handles missing and failed source independently, and refuses another owner or unknown evidence', async () => {
    const { service, source } = fixture()
    source
      .mockResolvedValueOnce(noEvidence('calendar'))
      .mockRejectedValueOnce(Error('internal path'))
    const selection = unwrap(await service.load(1, { kinds: ['calendar', 'workbook'] }))
    expect(selection.groups.map((group) => group.state)).toEqual(['missing', 'unavailable'])
    const request = {
      selectionId: selection.id,
      evidenceIds: [randomUUID()],
      title: 'Not used',
      audience: 'Planning',
      purpose: 'decision' as const,
    }
    refused(service.build(1, request), 'PRESENTATION_STALE')
    refused(service.build(2, request), 'PRESENTATION_STALE')
    expect(unwrap(service.discard(2, request)).discarded).toBe(false)
    expect(unwrap(service.discard(1, request)).discarded).toBe(true)
  })

  it('rebuilds with a new draft and invalidates the old approval', async () => {
    const { service, start, workbook } = fixture()
    const { selection, draft, request, approve } = await start()
    const newDraft = unwrap(
      service.build(1, {
        selectionId: selection.id,
        evidenceIds: [workbook.group.items[0]?.id ?? ''],
        title: 'New',
        audience: 'Leadership',
        purpose: 'working-session',
      }),
    )
    expect(newDraft.id).not.toBe(draft.id)
    refused(approve(), 'PRESENTATION_STALE')
    refused(await service.exportPdf(1, request), 'PRESENTATION_STALE')
    service.close(1)
    expect(unwrap(service.discard(1, { selectionId: selection.id })).discarded).toBe(false)
  })

  it('refuses stale source both before review and when bytes were rendered during replacement', async () => {
    const { service, start, workbook, pick, render, write } = fixture()
    const { approve, request } = await start()
    vi.mocked(workbook.isCurrent).mockReturnValue(false)
    refused(approve(), 'PRESENTATION_STALE')
    refused(await service.exportPdf(1, request), 'PRESENTATION_STALE')
    vi.mocked(workbook.isCurrent).mockReturnValue(true)
    render.mockImplementationOnce(async () => {
      vi.mocked(workbook.isCurrent).mockReturnValue(false)
      return bytes
    })
    refused(await service.exportPdf(1, request), 'PRESENTATION_STALE')
    expect(pick).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })

  it('handles a cancelled dialog and rejects stale evidence just before a selected save', async () => {
    const { service, start, workbook, write, pick, record } = fixture()
    const { request } = await start()
    pick.mockResolvedValueOnce(null)
    expect(unwrap(await service.exportPdf(1, request))).toEqual({ saved: false })
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ status: 'cancelled' }))
    pick.mockImplementationOnce(async () => {
      vi.mocked(workbook.isCurrent).mockReturnValue(false)
      return path
    })
    refused(await service.exportPdf(1, request), 'PRESENTATION_STALE')
    expect(write).not.toHaveBeenCalled()
  })

  it('reports render, path, collision and write failures without echoing sensitive paths', async () => {
    const { service, start, render, write, pick } = fixture()
    const { request } = await start()
    render.mockRejectedValueOnce(Error('private location'))
    refused(await service.exportPdf(1, request), 'PRESENTATION_RENDER_FAILED')
    expect(pick).not.toHaveBeenCalled()
    pick.mockResolvedValueOnce('relative.pdf').mockResolvedValueOnce(resolve('protected.txt'))
    refused(await service.exportPdf(1, request), 'PRESENTATION_SAVE_FAILED')
    refused(await service.exportPdf(1, request), 'PRESENTATION_SAVE_FAILED')
    expect(write).not.toHaveBeenCalled()
    write.mockRejectedValueOnce(Object.assign(Error(path), { code: 'EEXIST' }))
    refused(await service.exportPdf(1, request), 'PRESENTATION_FILE_EXISTS')
    write.mockRejectedValueOnce(Error(path))
    const result = await service.exportPdf(1, request)
    refused(result, 'PRESENTATION_SAVE_FAILED')
    expect(JSON.stringify(result)).not.toContain(path)
  })

  it('blocks overlapping steps and discards a closed owner during an awaited read', async () => {
    const { service, source, workbook } = fixture()
    let finish: (item: EvidenceRead) => void = () => {}
    source.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const loading = service.load(1, { kinds: ['workbook'] })
    refused(await service.load(1, { kinds: ['workbook'] }), 'PRESENTATION_BUSY')
    refused(
      service.build(1, {
        selectionId: randomUUID(),
        evidenceIds: [randomUUID()],
        title: 'Title',
        audience: 'Team',
        purpose: 'status',
      }),
      'PRESENTATION_BUSY',
    )
    refused(
      service.review(1, { draftId: randomUUID(), edits: revisions, reviewed: true }),
      'PRESENTATION_BUSY',
    )
    refused(await service.exportPdf(1, { approvalId: randomUUID() }), 'PRESENTATION_BUSY')
    service.close(1)
    finish(workbook)
    refused(await loading, 'PRESENTATION_STALE')
  })
})

describe('presentation IPC', () => {
  it.each(['did-start-navigation', 'did-navigate', 'render-process-gone', 'destroyed'])(
    'invalidates the owner even while Save is open: %s',
    async (name) => {
      const { service, pick, write, start } = fixture()
      const { request, approve } = await start()
      const owner = Object.assign(new EventEmitter(), { id: 1 })
      bindPresentationOwner(owner as unknown as WebContents, service.close)
      owner.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
      owner.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
      pick.mockImplementationOnce(async () => {
        owner.emit(name, { isMainFrame: true, isSameDocument: false })
        return path
      })
      refused(await service.exportPdf(1, request), 'PRESENTATION_STALE')
      expect(pick).toHaveBeenCalledOnce()
      expect(write).not.toHaveBeenCalled()
      refused(approve(), 'PRESENTATION_STALE')
      refused(await service.exportPdf(1, request), 'PRESENTATION_STALE')
    },
  )

  it('trusts only the owning renderer main frame before allowing validated operations', async () => {
    const { service, source } = fixture()
    const handle = vi.fn()
    const url = 'file:///desk/index.html'
    const mainFrame = { url }
    const sender = { mainFrame, id: 1, isDestroyed: () => false } as unknown as WebContents
    const event = (override?: object) =>
      ({ sender, senderFrame: mainFrame, ...override }) as unknown as IpcMainInvokeEvent
    registerPresentationIpc({
      ipcMain: { handle },
      navigationTargets: { appFileUrl: url, devServerUrl: undefined },
      getOwner: () => sender,
      service,
      drafts: { get: vi.fn(), save: vi.fn(), discard: vi.fn() },
    })
    const hook = handle.mock.calls.find(([key]) => key === IPC_CHANNELS.presentationLoad)?.[1]
    expect(hook).toBeTypeOf('function')
    await expect(
      hook(event({ sender: { id: 2, mainFrame } }), { kinds: ['calendar'] }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'UNTRUSTED_SENDER' } })
    await expect(
      hook(event({ senderFrame: { url } }), { kinds: ['calendar'] }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'UNTRUSTED_SENDER' } })
    await expect(hook(event(), { kinds: ['calendar', 'calendar'] })).resolves.toMatchObject({
      ok: false,
      error: { code: 'INVALID_PAYLOAD' },
    })
    await expect(
      hook(event(), { kinds: ['calendar'], path: '/private/path' }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })
    expect(source).not.toHaveBeenCalled()
    await expect(hook(event(), { kinds: ['calendar'] })).resolves.toMatchObject({ ok: true })
    expect(source).toHaveBeenCalledOnce()
    const reviewer = handle.mock.calls.find(([key]) => key === IPC_CHANNELS.presentationReview)?.[1]
    await expect(
      reviewer(event(), { draftId: randomUUID(), edits: revisions, reviewed: false }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })
    const exporter = handle.mock.calls.find(([key]) => key === IPC_CHANNELS.presentationExport)?.[1]
    await expect(
      exporter(event(), { approvalId: randomUUID(), html: '<img src="https://example.invalid">' }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })
  })
})
