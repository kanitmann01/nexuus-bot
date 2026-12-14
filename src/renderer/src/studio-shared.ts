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
export const BODY = 'm-0 break-words text-sm text-[var(--text-2)]'
/** A section-level error line. */
export const ERROR_LINE = 'm-0 break-words text-sm text-[var(--bad)]'
/** A field-level error, smaller than the section line. */
export const ERROR = 'm-0 break-words text-xs text-[var(--bad)]'
export const FIELD =
  'rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] disabled:opacity-50'
export const TEXTAREA = `${FIELD} min-h-[120px] resize-y [font-family:var(--font-mono)]`
export const LABEL = 'text-sm font-medium'

export const describedBy = (id: string, error: string | null): string | undefined =>
  error === null ? undefined : `${id}-error`

/** The ids a control describes itself by: its counters, then its error. */
export const describedByAll = (
  id: string,
  error: string | null,
  ...extra: string[]
): string | undefined => {
  const ids = error === null ? extra : [...extra, `${id}-error`]
  return ids.length === 0 ? undefined : ids.join(' ')
}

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
  /** The last publish failure, kept so a remount can still show it. */
  readonly publishError: IpcError | null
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

/** Drop reasons for publications that are no longer pending a decision. */
export const pruneRefusalReasons = (pending: ReadonlySet<string>): void => {
  for (const pendingId of [...refusalReasons.keys()]) {
    if (!pending.has(pendingId)) refusalReasons.delete(pendingId)
  }
}

/** Whether any Studio work is unsaved: a draft or a refusal reason. */
export const hasAnyStudioDraft = (): boolean => drafts.size > 0 || refusalReasons.size > 0

/** Test seam: the session stores outlive one render, so each test starts empty. */
export const resetStudioDrafts = (): void => {
  drafts.clear()
  refusalReasons.clear()
}

/**
 * In-flight Studio writes, counted per key (a plugin id or a pending id). A
 * Map, not a plain object: a valid id like "constructor" or "__proto__" must
 * count and clear like any other key, where a Record would resolve
 * Object.prototype members and wedge the count at NaN forever.
 */
export type BusyCounts = ReadonlyMap<string, number>

/** Add or remove one in-flight write for a key; the key drops out at zero. */
export const adjustBusy = (counts: BusyCounts, key: string, delta: number): BusyCounts => {
  const nextCount = (counts.get(key) ?? 0) + delta
  const next = new Map(counts)
  if (nextCount <= 0) {
    next.delete(key)
  } else {
    next.set(key, nextCount)
  }
  return next
}

/** Whether any counted write is still in flight. */
export const hasInFlightBusy = (counts: BusyCounts): boolean => {
  for (const count of counts.values()) {
    if (count > 0) return true
  }
  return false
}
