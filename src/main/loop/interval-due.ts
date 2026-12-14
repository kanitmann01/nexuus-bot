/**
 * Whether the loop interval has elapsed, a pure port of Agent Desk's
 * schedule.interval_due. The first sighting fires and seeds now, so the
 * first pass comes at once and the interval counts from it. A stored value
 * this build cannot parse fires once and reseeds, so a damaged latch cannot
 * fire a burst and then settles into a known good interval. Zero or
 * negative minutes is never due.
 */

export interface IntervalDue {
  readonly due: boolean
  readonly storeIso: string | null
}

export const intervalDue = (
  lastRunIso: string | null | undefined,
  intervalMinutes: number,
  nowMs: number,
): IntervalDue => {
  if (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0) {
    return { due: false, storeIso: null }
  }
  const nowIso = new Date(nowMs).toISOString()
  if (!lastRunIso) return { due: true, storeIso: nowIso }
  const lastMs = Date.parse(lastRunIso)
  if (Number.isNaN(lastMs)) return { due: true, storeIso: nowIso }
  if (nowMs - lastMs >= intervalMinutes * 60_000) return { due: true, storeIso: nowIso }
  return { due: false, storeIso: null }
}

/** The stored latch as epoch ms, or null when absent or unparseable. */
export const latchEpochMs = (lastRunIso: string | null | undefined): number | null => {
  if (!lastRunIso) return null
  const parsed = Date.parse(lastRunIso)
  return Number.isNaN(parsed) ? null : parsed
}
