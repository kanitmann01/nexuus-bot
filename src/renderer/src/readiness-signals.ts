import type { WorkSourceState } from '../../shared/work-view'

/**
 * The two in-process signals the header readiness pill reads.
 *
 * `sources` is published by the combined work view (it is the one place that
 * already reads workbook, calendar and mail together), so the pill never makes
 * a second source read just to colour a badge. `readiness` is a plain refresh
 * signal: anything that can change whether the agent is ready - a saved
 * setting or secret, a mail change - asks the pill to re-read the AI
 * connection. Neither is a polling loop.
 */
export interface SourcesSnapshot {
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  readonly sources: readonly WorkSourceState[]
}

const IDLE: SourcesSnapshot = { status: 'idle', sources: [] }

let sources: SourcesSnapshot = IDLE
const sourceListeners = new Set<() => void>()

/** Publishes the latest source reading; every mounted pill re-renders. */
export const publishSources = (next: SourcesSnapshot): void => {
  sources = next
  for (const listener of [...sourceListeners]) listener()
}

export const getSourcesSnapshot = (): SourcesSnapshot => sources

export const subscribeSources = (listener: () => void): (() => void) => {
  sourceListeners.add(listener)
  return () => {
    sourceListeners.delete(listener)
  }
}

const refreshListeners = new Set<() => void>()

/** Tells the readiness pill that the AI connection may have changed. */
export const notifyReadinessChanged = (): void => {
  for (const listener of [...refreshListeners]) listener()
}

export const subscribeReadinessChanged = (listener: () => void): (() => void) => {
  refreshListeners.add(listener)
  return () => {
    refreshListeners.delete(listener)
  }
}

/** Tests only: forget the last published reading so a case cannot inherit another. */
export const resetReadinessSignals = (): void => {
  sources = IDLE
}
