import { randomUUID } from 'node:crypto'
import { extname, isAbsolute, win32 } from 'node:path'
import type { IpcErrorCode, IpcResult } from '../../shared/ipc-contract'
import {
  PRESENTATION_KIND_LABELS,
  type PresentationBuild,
  type PresentationBuildResult,
  type PresentationDiscard,
  type PresentationDiscardResult,
  type PresentationDraft,
  type PresentationExport,
  type PresentationExportResult,
  type PresentationKind,
  type PresentationLoad,
  type PresentationLoadResult,
  type PresentationReview,
  type PresentationReviewResult,
  type PresentationSelection,
} from '../../shared/presentation'
import {
  composePresentationDeck,
  initialPresentationEdits,
  type PresentationDeck,
} from '../../shared/presentation-deck'
import { type ActivityRecorder, recordSafely } from '../activity/activity-store'
import type { EvidenceRead } from './presentation-evidence'

const failure = (code: IpcErrorCode, message: string): IpcResult<never> => ({
  ok: false,
  error: { code, message },
})
const stale = () =>
  failure(
    'PRESENTATION_STALE',
    'The selected evidence changed or expired. Find local evidence again.',
  )
const busy = () => failure('PRESENTATION_BUSY', 'Wait for the current presentation step to finish.')

interface CurrentSelection {
  owner: number
  selection: PresentationSelection
  reads: EvidenceRead[]
}
interface CurrentDraft {
  draft: PresentationDraft
  reads: EvidenceRead[]
}
interface ReviewApproval {
  id: string
  deck: PresentationDeck
}

export interface PresentationService {
  load(owner: number, request: PresentationLoad): Promise<PresentationLoadResult>
  build(owner: number, request: PresentationBuild): PresentationBuildResult
  review(owner: number, request: PresentationReview): PresentationReviewResult
  exportPdf(owner: number, request: PresentationExport): Promise<PresentationExportResult>
  discard(owner: number, request: PresentationDiscard): PresentationDiscardResult
  close(owner: number): void
}

interface PresentationDeps {
  readonly read: (kind: PresentationKind, at: number) => Promise<EvidenceRead>
  readonly renderPdf: (deck: PresentationDeck) => Promise<Buffer>
  readonly pickDestination: () => Promise<string | null>
  /** Exclusive write of an already-rendered PDF. Main alone chooses the target path. */
  readonly writePdf: (path: string, pdf: Buffer) => Promise<void>
  readonly activity?: ActivityRecorder
  readonly now?: () => number
}

const stillCurrent = (reads: readonly EvidenceRead[]): boolean => {
  try {
    return reads.every((read) => read.isCurrent())
  } catch {
    return false
  }
}

/**
 * One bounded, in-memory run. Only trusted renderer IPC can call this service.
 * It is not a model tool, a plugin capability, or a background job.
 */
export const createPresentationService = (deps: PresentationDeps): PresentationService => {
  let current: CurrentSelection | undefined
  let staged: CurrentDraft | undefined
  let approval: ReviewApproval | undefined
  let pending: { owner: number; closed: boolean } | undefined

  const reset = () => {
    current = undefined
    staged = undefined
    approval = undefined
  }
  const logExport = (status: 'ok' | 'cancelled' | 'error', detailCode?: IpcErrorCode) =>
    recordSafely(deps.activity, {
      kind: 'File',
      action: 'export',
      target: 'Presentation PDF',
      status,
      detailCode,
    })

  return {
    async load(owner, request) {
      if (pending) return busy()
      reset()
      const job = { owner, closed: false }
      pending = job
      try {
        const capturedAt = (deps.now ?? Date.now)()
        const reads = await Promise.all(
          request.kinds.map(async (kind) => {
            try {
              return await deps.read(kind, capturedAt)
            } catch {
              return {
                group: { kind, state: 'unavailable' as const, available: 0, items: [] },
                isCurrent: () => false,
              }
            }
          }),
        )
        // A source can be paused, replaced or disconnected while its sibling
        // is still loading. Never publish its earlier rows in the picker.
        // A source unavailable from the start may still be shown as such.
        if (job.closed || !stillCurrent(reads.filter(({ group }) => group.state === 'ready')))
          return stale()
        const selection: PresentationSelection = {
          id: randomUUID(),
          capturedAt,
          groups: reads.map(({ group }) => group),
        }
        for (const { group } of reads) {
          recordSafely(deps.activity, {
            kind: 'File',
            action: 'read presentation evidence',
            target: PRESENTATION_KIND_LABELS[group.kind],
            status: group.state === 'ready' || group.state === 'empty' ? 'ok' : group.state,
          })
        }
        current = { owner, selection, reads }
        return { ok: true, data: selection }
      } finally {
        pending = undefined
      }
    },
    build(owner, request) {
      if (pending) return busy()
      if (current?.owner !== owner || current.selection.id !== request.selectionId) return stale()
      const evidence = current.selection.groups
        .flatMap((group) => group.items)
        .filter((item) => request.evidenceIds.includes(item.id))
      if (evidence.length !== request.evidenceIds.length) return stale()
      const reads = current.reads.filter(({ group }) =>
        evidence.some((item) => item.details.type === group.kind),
      )
      if (!stillCurrent(reads)) return stale()
      const brief = { title: request.title, purpose: request.purpose, audience: request.audience }
      const draft: PresentationDraft = {
        id: randomUUID(),
        capturedAt: current.selection.capturedAt,
        brief,
        evidence,
        edits: initialPresentationEdits(brief.title, brief.purpose),
      }
      staged = { draft, reads }
      approval = undefined
      return { ok: true, data: draft }
    },
    review(owner, request) {
      if (pending) return busy()
      if (
        current?.owner !== owner ||
        staged?.draft.id !== request.draftId ||
        !request.reviewed ||
        !stillCurrent(staged.reads)
      )
        return stale()
      approval = { id: randomUUID(), deck: composePresentationDeck(staged.draft, request.edits) }
      return { ok: true, data: { approvalId: approval.id } }
    },
    async exportPdf(owner, request) {
      if (pending) return busy()
      if (current?.owner !== owner || approval?.id !== request.approvalId || !staged) return stale()
      const reviewed = approval
      const { reads } = staged
      const job = { owner, closed: false }
      const valid = () =>
        approval === reviewed && !job.closed && current?.owner === owner && stillCurrent(reads)
      if (!valid()) return stale()
      pending = job
      try {
        let pdf: Buffer
        try {
          pdf = await deps.renderPdf(reviewed.deck)
        } catch {
          logExport('error', 'PRESENTATION_RENDER_FAILED')
          return failure(
            'PRESENTATION_RENDER_FAILED',
            'The slides could not be rendered. No PDF was saved.',
          )
        }
        if (!valid()) return stale()
        try {
          const chosen = await deps.pickDestination()
          if (chosen === null) {
            logExport('cancelled')
            return { ok: true, data: { saved: false } }
          }
          if (!valid()) return stale()
          if (!isAbsolute(chosen) || extname(chosen).toLowerCase() !== '.pdf') {
            logExport('error', 'PRESENTATION_SAVE_FAILED')
            return failure('PRESENTATION_SAVE_FAILED', 'Choose a new file with a .pdf extension.')
          }
          await deps.writePdf(chosen, pdf)
          approval = undefined
          logExport('ok')
          return { ok: true, data: { saved: true, fileName: win32.basename(chosen) } }
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
            logExport('error', 'PRESENTATION_FILE_EXISTS')
            return failure(
              'PRESENTATION_FILE_EXISTS',
              'That file already exists. Choose a different name to keep the existing file.',
            )
          }
          logExport('error', 'PRESENTATION_SAVE_FAILED')
          return failure(
            'PRESENTATION_SAVE_FAILED',
            'The PDF could not be saved. Pick another folder.',
          )
        }
      } finally {
        pending = undefined
      }
    },
    discard(owner, request) {
      const discarded = current?.owner === owner && current.selection.id === request.selectionId
      if (discarded) reset()
      return { ok: true, data: { discarded } }
    },
    close(owner) {
      if (current?.owner === owner) reset()
      if (pending?.owner === owner) pending.closed = true
    },
  }
}
