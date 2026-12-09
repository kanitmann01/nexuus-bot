/** The single owner of the ask deadlines and their user-facing messages. */

/**
 * Eval-only override. Production never sets these variables, so the shipped
 * deadlines are exactly the constants below; a real-model eval can widen them
 * for a slow reasoning model without touching app behaviour.
 */
const evalMs = (name: string, fallback: number): number => {
  const raw = process.env[name]?.trim()
  if (!raw) return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? value : fallback
}

export const ASK_IDLE_MS = evalMs('NEXUUS_EVAL_IDLE_MS', 15_000)
export const ASK_OVERALL_MS = evalMs('NEXUUS_EVAL_OVERALL_MS', 120_000)
export const ASK_TIMEOUT_MESSAGES = {
  idle: `The AI provider did not answer within ${ASK_IDLE_MS / 1000} seconds (timeout).`,
  overall: `The AI provider exceeded the ${ASK_OVERALL_MS / 1000}-second overall limit (timeout).`,
} as const
