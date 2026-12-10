import type { Brief } from './brief'
import type { IpcError } from './ipc-contract'

/** The part of the desk a broken health signal points at. */
export type DeskHealthReason = 'data-source' | 'workbook' | 'inbox'

/**
 * What the desk can honestly say about its own ability to work:
 * `healthy` when every readable source answered, `blocked` when one is known
 * broken, and `unknown` when the last read failed without naming a source.
 */
export type DeskHealth =
  | { readonly status: 'healthy' }
  | { readonly status: 'blocked'; readonly reason: DeskHealthReason }
  | { readonly status: 'unknown' }

/** The existing reads the signal is composed from; nothing here is stored. */
export interface DeskHealthInput {
  /** The last successful brief, or null when none has loaded. */
  readonly brief: Brief | null
  /** The last brief read error, or null. */
  readonly error: Pick<IpcError, 'code'> | null
}

const HEALTHY: DeskHealth = { status: 'healthy' }
const UNKNOWN: DeskHealth = { status: 'unknown' }

/**
 * One read-only health signal derived from state the desk already has: the
 * brief carries the data source's workbook status and proves the inbox store
 * answered, and a named inbox failure is the one error that identifies a
 * broken part. Any other failed read stays `unknown` - one failed IPC call is
 * not evidence that the whole desk is broken (D34/D43).
 */
export const deriveDeskHealth = ({ brief, error }: DeskHealthInput): DeskHealth => {
  if (error) {
    return error.code === 'INBOX_UNAVAILABLE' ? { status: 'blocked', reason: 'inbox' } : UNKNOWN
  }
  if (!brief) return UNKNOWN
  const { workbook } = brief
  if (workbook.status === 'invalid') return { status: 'blocked', reason: 'workbook' }
  if (workbook.status === 'missing') {
    return {
      status: 'blocked',
      reason: workbook.reason === 'no_data_source' ? 'data-source' : 'workbook',
    }
  }
  return HEALTHY
}

const BLOCKED_LABEL: Record<DeskHealthReason, string> = {
  'data-source': 'Data folder unavailable',
  workbook: 'Workbook unavailable',
  inbox: 'Inbox unavailable',
}

/** The face's tooltip line while the desk is blocked, or undefined otherwise. */
export const deskHealthLabel = (health: DeskHealth): string | undefined =>
  health.status === 'blocked' ? BLOCKED_LABEL[health.reason] : undefined
