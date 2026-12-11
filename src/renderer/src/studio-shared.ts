import type { IpcError } from '../../shared/ipc-contract'

/**
 * The chrome the Studio screen and its editor share. Kept in one place so the
 * two files cannot drift on the failure envelope or the card surfaces.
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
