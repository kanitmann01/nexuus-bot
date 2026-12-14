import type { SourceFreshnessRow } from '../../shared/sources'
import type { AgentLoopStep } from './agent-loop'

/** The pass order slot for the sources step; later slots keep their gaps. */
export const STEP_ORDER_SOURCES = 100

/**
 * Step 100: read every source fresh before the pass recommends anything.
 * A down source is its own honest freshness row, never a pass failure:
 * pollAll joins any poll already running instead of starting a second.
 */
export const createSourcesStep = (deps: {
  readonly pollAll: () => Promise<readonly SourceFreshnessRow[]>
}): AgentLoopStep => ({
  name: 'sources',
  order: STEP_ORDER_SOURCES,
  run: async () => {
    const rows = await deps.pollAll()
    return { sources: rows.length }
  },
})
