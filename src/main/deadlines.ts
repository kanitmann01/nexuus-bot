/** The single owner of the ask deadlines and their user-facing messages. */

/**
 * Eval-only override. It applies only when the process explicitly sets
 * NEXUUS_EVAL=1, so the app ignores these variables and keeps the shipped
 * deadlines exactly; a real-model eval can widen them for a slow reasoning
 * model without touching app behaviour.
 */
const evalMs = (name: string, fallback: number): number => {
  if (process.env.NEXUUS_EVAL !== '1') return fallback
  const raw = process.env[name]?.trim()
  if (!raw) return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? value : fallback
}

export const ASK_IDLE_MS = evalMs('NEXUUS_EVAL_IDLE_MS', 15_000)
export const ASK_OVERALL_MS = evalMs('NEXUUS_EVAL_OVERALL_MS', 120_000)
export const ASK_TIMEOUT_MESSAGES = {
  // The model itself went quiet: this one is about the AI provider.
  idle: `The AI provider did not answer within ${ASK_IDLE_MS / 1000} seconds (timeout).`,
  // The whole request ran long, tool work included, so it does not blame the provider.
  overall: `The whole request, tool work included, took longer than the ${ASK_OVERALL_MS / 1000}-second overall limit (timeout).`,
} as const
