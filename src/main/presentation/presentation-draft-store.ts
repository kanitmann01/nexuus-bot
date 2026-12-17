import { randomUUID } from 'node:crypto'
import type { IpcErrorCode, IpcResult } from '../../shared/ipc-contract'
import {
  type DiscardSavedPresentationDraft,
  type DiscardSavedPresentationDraftResult,
  discardSavedPresentationDraftSchema,
  type GetSavedPresentationDraftResult,
  type SavedPresentationDraft,
  type SavePresentationDraft,
  type SavePresentationDraftResult,
  savedPresentationDraftSchema,
  savePresentationDraftSchema,
} from '../../shared/presentation'
import type { DatabaseHandle } from '../database/database'
import { deleteSetting, getSetting, setSetting } from '../database/settings-repository'

// Never register this key in Settings or Activity. It is private to the Builder.
const DRAFT_KEY = 'presentation_saved_draft'
const MAX_STORED_TEXT = 4096

const failure = (code: IpcErrorCode, message: string): IpcResult<never> => ({
  ok: false,
  error: { code, message },
})
const changed = () =>
  failure(
    'PRESENTATION_DRAFT_CHANGED',
    'The saved draft changed. Check it again before replacing or discarding it.',
  )
const unavailable = () =>
  failure(
    'PRESENTATION_DRAFT_UNAVAILABLE',
    'The saved draft could not be accessed. Its stored copy was not changed.',
  )
const invalid = () => failure('INVALID_PAYLOAD', 'The briefing draft request is not valid.')

export interface PresentationDraftStore {
  get(): GetSavedPresentationDraftResult
  save(request: SavePresentationDraft): SavePresentationDraftResult
  discard(request: DiscardSavedPresentationDraft): DiscardSavedPresentationDraftResult
}

/**
 * One profile-local row. Compare and write under the same SQLite transaction;
 * a refused write never deletes or partially replaces an earlier draft.
 * No evidence, source permissions, or exports go through this store.
 */
export const createPresentationDraftStore = (database: DatabaseHandle): PresentationDraftStore => {
  const read = (): SavedPresentationDraft | null => {
    const raw = getSetting(database, DRAFT_KEY)
    if (raw === null) return null
    if (raw.length > MAX_STORED_TEXT)
      throw new Error('Presentation draft exceeds its storage bound')
    return savedPresentationDraftSchema.parse(JSON.parse(raw))
  }

  return {
    get() {
      try {
        return { ok: true, data: read() }
      } catch {
        return unavailable()
      }
    },
    save(request) {
      const parsed = savePresentationDraftSchema.safeParse(request)
      if (!parsed.success) return invalid()
      const { expectedRevision, wording } = parsed.data
      try {
        return database.sqlite
          .transaction((): SavePresentationDraftResult => {
            if ((read()?.revision ?? null) !== expectedRevision) return changed()
            const draft: SavedPresentationDraft = { version: 1, revision: randomUUID(), wording }
            setSetting(database, DRAFT_KEY, JSON.stringify(draft))
            return { ok: true, data: draft }
          })
          .immediate()
      } catch {
        return unavailable()
      }
    },
    discard(request) {
      const parsed = discardSavedPresentationDraftSchema.safeParse(request)
      if (!parsed.success) return invalid()
      try {
        return database.sqlite
          .transaction((): DiscardSavedPresentationDraftResult => {
            if (read()?.revision !== parsed.data.expectedRevision) return changed()
            deleteSetting(database, DRAFT_KEY)
            return { ok: true, data: { discarded: true } }
          })
          .immediate()
      } catch {
        return unavailable()
      }
    },
  }
}
