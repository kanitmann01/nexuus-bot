/** The single owner of the ask deadlines and their user-facing messages. */
export const ASK_IDLE_MS = 15_000
export const ASK_OVERALL_MS = 120_000
export const ASK_TIMEOUT_MESSAGES = {
  idle: 'The AI provider did not answer within 15 seconds (timeout).',
  overall: 'The AI provider exceeded the 120-second overall limit (timeout).',
} as const
