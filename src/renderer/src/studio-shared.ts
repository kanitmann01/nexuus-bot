import type { IpcError } from '../../shared/ipc-contract'
import type { StudioPlugin } from '../../shared/studio'

/**
 * The chrome and session state the Studio screen and its editor share. Kept in
 * one place so the two files cannot drift on the failure envelope, the card
 * surfaces or the draft store.
 */

/** The typed failure a renderer shows when the bridge itself rejects. */
export const bridgeFailure: IpcError = {
  code: 'INTERNAL',
  message: 'The main process did not respond.',
}

export const CARD =
  'rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-5 py-4'
export const INNER =
  'rounded-[var(--r-card)] border border-[var(--rule)] bg-[var(--surface)] px-4 py-3'
export const MUTED = 'm-0 break-words text-xs text-[var(--muted)]'

/** The editable plugin fields; the publish inputs sit beside them in the snapshot. */
export interface DraftFields {
  readonly id: string
  readonly name: string
  readonly version: string
  readonly summary: string
  readonly category: string
  readonly tagsText: string
  readonly icon: string
  readonly license: string
  readonly manifestText: string
  readonly widgetUiText: string
  readonly sampleText: string
}

export const initialFields = (plugin: StudioPlugin | null): DraftFields => ({
  id: plugin?.id ?? '',
  name: plugin?.name ?? '',
  version: plugin?.version ?? '0.1.0',
  summary: plugin?.summary ?? '',
  category: plugin?.category ?? '',
  tagsText: plugin?.tags.join(', ') ?? '',
  icon: plugin?.icon ?? '',
  license: plugin?.license ?? 'MIT',
  manifestText: JSON.stringify(plugin?.manifest ?? {}, null, 2),
  widgetUiText: JSON.stringify(plugin?.widgetUi ?? {}, null, 2),
  sampleText: JSON.stringify(plugin?.sample ?? {}, null, 2),
})

export const sameFields = (left: DraftFields, right: DraftFields): boolean =>
  (Object.keys(left) as (keyof DraftFields)[]).every((key) => left[key] === right[key])

export interface StudioDraftSnapshot {
  readonly fields: DraftFields
  readonly revision: number | null
  readonly changelog: string
  readonly grant: boolean
}

// Session-only drafts, keyed by kind and id so a plugin literally named "new"
// cannot collide with the new-plugin slot. Module state survives the editor
// unmounting, which is what a rail switch does. Nothing here is persisted
// across restarts, so an old-shaped key from a previous build cannot exist.
export const NEW_DRAFT_KEY = 'new'
export const pluginDraftKey = (id: string): string => `plugin:${id}`

const drafts = new Map<string, StudioDraftSnapshot>()

export const getStudioDraft = (key: string): StudioDraftSnapshot | null => drafts.get(key) ?? null
export const setStudioDraft = (key: string, snapshot: StudioDraftSnapshot): void => {
  drafts.set(key, snapshot)
}
export const deleteStudioDraft = (key: string): void => {
  drafts.delete(key)
}

/** Whether this session holds unsaved edits for a plugin (or the new-plugin slot). */
export const hasStudioDraft = (key: string): boolean => drafts.has(key)

// A refusal reason is a draft too: it lives per publication so a rail switch
// or a reopened form keeps what was typed.
const refusalReasons = new Map<string, string>()

export const getRefusalReason = (pendingId: string): string => refusalReasons.get(pendingId) ?? ''
export const setRefusalReason = (pendingId: string, reason: string): void => {
  if (reason === '') refusalReasons.delete(pendingId)
  else refusalReasons.set(pendingId, reason)
}
export const deleteRefusalReason = (pendingId: string): void => {
  refusalReasons.delete(pendingId)
}

/** Test seam: the session stores outlive one render, so each test starts empty. */
export const resetStudioDrafts = (): void => {
  drafts.clear()
  refusalReasons.clear()
}
