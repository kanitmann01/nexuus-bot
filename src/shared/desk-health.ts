import type { Brief } from './brief'
import type { IpcError } from './ipc-contract'

/** The part of the desk a broken health signal points at. */
export type DeskHealthReason = 'workbook' | 'inbox'

/**
 * What the desk can honestly say about its own ability to work:
 * `healthy` when the brief answered, `first-look` when no workbook is there
 * yet, `blocked` when a source is known broken, and `unknown` when the last
 * read failed without naming a source.
 */
export type DeskHealth =
  | { readonly status: 'healthy' }
  | { readonly status: 'first-look' }
  | { readonly status: 'blocked'; readonly reason: DeskHealthReason; readonly detail?: string }
  | { readonly status: 'unknown' }

/** The existing reads the signal is composed from; nothing here is stored. */
export interface DeskHealthInput {
  /** The last successful brief, or null when none has loaded. */
  readonly brief: Brief | null
  /** The last brief read error, or null. */
  readonly error: Pick<IpcError, 'code'> | null
}

/** How often a blocked desk re-reads itself while the Desk is on screen. */
export const DESK_HEALTH_RETRY_MS = 15_000

const HEALTHY: DeskHealth = { status: 'healthy' }
const FIRST_LOOK: DeskHealth = { status: 'first-look' }
const UNKNOWN: DeskHealth = { status: 'unknown' }

/**
 * One read-only health signal derived from state the desk already has: the
 * brief carries the workbook parse status and proves the inbox store answered,
 * and a named inbox failure is the one error that identifies a broken part.
 * Any other failed read stays `unknown` - one failed IPC call is not evidence
 * that the whole desk is broken (D34/D43).
 *
 * A missing workbook is a first look, not a broken desk: the calm first-run
 * copy owns that state. An invalid or unreadable workbook stays blocked.
 */
export const deriveDeskHealth = ({ brief, error }: DeskHealthInput): DeskHealth => {
  if (error) {
    return error.code === 'INBOX_UNAVAILABLE' ? { status: 'blocked', reason: 'inbox' } : UNKNOWN
  }
  if (!brief) return UNKNOWN
  const { workbook } = brief
  if (workbook.status === 'invalid')
    return {
      status: 'blocked',
      reason: 'workbook',
      ...(workbook.reason ? { detail: workbook.reason } : {}),
    }
  if (workbook.status === 'missing') {
    // The brief says a snapshot exists: the source was readable before, so its
    // absence now is a break, not a first look.
    return workbook.hadBaseline ? { status: 'blocked', reason: 'workbook' } : FIRST_LOOK
  }
  return HEALTHY
}

const BLOCKED_LABEL: Record<DeskHealthReason, string> = {
  workbook: 'Workbook unavailable',
  inbox: 'Inbox unavailable',
}

/** The face's tooltip line while the desk is blocked, or undefined otherwise. */
export const deskHealthLabel = (health: DeskHealth): string | undefined =>
  health.status === 'blocked' ? BLOCKED_LABEL[health.reason] : undefined

/** The visible, accessible line for a state that is not quietly healthy. */
export const deskHealthText = (health: DeskHealth): string | null => {
  if (health.status === 'healthy') return null
  if (health.status === 'first-look') return 'First look: no workbook yet.'
  if (health.status === 'unknown') return null
  return `Desk needs attention: ${BLOCKED_LABEL[health.reason]}.${health.detail ? ` ${health.detail}` : ''}`
}
