import { z } from 'zod'

/**
 * The local-only onboarding funnel. Every event is a name plus a small closed
 * set of non-PII properties; prompt text, answer text, file names or paths,
 * secrets and email addresses have no field to travel in. Nothing here leaves
 * the machine: the only writer is the local SQLite database.
 */

/** Bumped when an event's meaning or property set changes. */
export const ONBOARDING_EVENT_SCHEMA_VERSION = 1

export const ONBOARDING_EVENT_NAMES = [
  'arrival_viewed',
  'arrival_completed',
  'arrival_skipped',
  'data_validation_result',
  'connection_test_result',
  'first_brief_rendered',
  'onboarding_activated',
  'first_ask_sent',
  'first_ask_streamed',
  'first_proposal',
  'first_approval',
  'first_dismissal',
] as const

export const onboardingEventNameSchema = z.enum(ONBOARDING_EVENT_NAMES)
export type OnboardingEventName = z.infer<typeof onboardingEventNameSchema>

export const ONBOARDING_STEP_IDS = [
  'arrival',
  'data',
  'connection',
  'extras',
  'brief',
  'ask',
  'proposal',
] as const

export const onboardingStepIdSchema = z.enum(ONBOARDING_STEP_IDS)
export type OnboardingStepId = z.infer<typeof onboardingStepIdSchema>

/** The step an event belongs to; the caller never chooses it, so it cannot lie. */
export const ONBOARDING_EVENT_STEPS: Readonly<Record<OnboardingEventName, OnboardingStepId>> = {
  arrival_viewed: 'arrival',
  arrival_completed: 'arrival',
  arrival_skipped: 'arrival',
  data_validation_result: 'data',
  connection_test_result: 'connection',
  first_brief_rendered: 'brief',
  onboarding_activated: 'brief',
  first_ask_sent: 'ask',
  first_ask_streamed: 'ask',
  first_proposal: 'proposal',
  first_approval: 'proposal',
  first_dismissal: 'proposal',
}

/**
 * Events that describe a "first": the store keeps at most one row per name, so
 * replaying onboarding or reopening the desk cannot inflate the funnel.
 */
export const ONBOARDING_ONCE_EVENTS: ReadonlySet<OnboardingEventName> = new Set([
  'first_brief_rendered',
  'onboarding_activated',
  'first_ask_sent',
  'first_ask_streamed',
  'first_proposal',
  'first_approval',
  'first_dismissal',
])

const resultSchema = z.enum([
  'ok',
  'found',
  'missing',
  'invalid',
  'failed',
  'skipped',
  'completed',
  'connected',
  'unavailable',
])

const reasonSchema = z.enum([
  'oversized',
  'malformed',
  'unreadable',
  'timeout',
  'unauthorized',
  'rate-limited',
  'network',
  'provider-error',
  'invalid-response',
  'not-configured',
])

const outcomeSchema = z.enum(['proposed', 'approved', 'dismissed', 'executed', 'failed'])

/** A machine code such as MODEL_UNAUTHORIZED; never prose. */
const codeSchema = z.string().regex(/^[A-Z][A-Z0-9_]{0,47}$/)

/** Only these keys can ever be stored, each with a closed value set. */
const ONBOARDING_PROPERTY_SCHEMAS = {
  result: resultSchema,
  reason: reasonSchema,
  code: codeSchema,
  count: z.number().int().min(0).max(1_000_000),
  outcome: outcomeSchema,
} as const

export const ONBOARDING_PROPERTY_KEYS = Object.keys(
  ONBOARDING_PROPERTY_SCHEMAS,
) as readonly (keyof typeof ONBOARDING_PROPERTY_SCHEMAS)[]

/**
 * Patterns no allowed value may match. They are the shapes of everything the
 * ticket forbids, so a value smuggled into a legal key is still refused.
 */
const FORBIDDEN_VALUE_PATTERNS: readonly RegExp[] = [
  /@/, // an email address needs @
  /[\\/]/, // a path separator
  /^[A-Za-z]:/, // a Windows drive
  /\s/, // prose (a prompt or an answer) has spaces
  /\.(?:[A-Za-z0-9]{1,5})$/, // a file name's extension
  /^(?:sk|pk|ghp|gho|ghs|github_pat|xox[baprs])[-_]/i, // known token prefixes
  /^(?:AKIA|ASIA)[A-Z0-9]{16}$/, // an AWS access key id has no separator
  /-----BEGIN/, // a key block
]

export const isForbiddenOnboardingValue = (value: string): boolean =>
  FORBIDDEN_VALUE_PATTERNS.some((pattern) => pattern.test(value))

const hasForbiddenValue = (properties: Record<string, unknown>): boolean =>
  Object.values(properties).some(
    (value) => typeof value === 'string' && isForbiddenOnboardingValue(value),
  )

export const onboardingPropertiesSchema = z
  .strictObject({
    result: resultSchema.optional(),
    reason: reasonSchema.optional(),
    code: codeSchema.optional(),
    count: z.number().int().min(0).max(1_000_000).optional(),
    outcome: outcomeSchema.optional(),
  })
  .refine((properties) => !hasForbiddenValue(properties), {
    message: 'Onboarding properties must not carry personal or free-form text.',
  })

export type OnboardingProperties = z.infer<typeof onboardingPropertiesSchema>

/** What the renderer may ask main to record. The session and clock stay in main. */
export const onboardingRecordRequestSchema = z.strictObject({
  eventName: onboardingEventNameSchema,
  properties: onboardingPropertiesSchema.optional(),
})

export type OnboardingRecordRequest = z.infer<typeof onboardingRecordRequestSchema>

/** One stored event, as the JSON export writes it. */
export const onboardingEventSchema = z.strictObject({
  schemaVersion: z.literal(ONBOARDING_EVENT_SCHEMA_VERSION),
  ts: z.number().int().nonnegative(),
  sessionId: z.string().uuid(),
  eventName: onboardingEventNameSchema,
  stepId: onboardingStepIdSchema,
  properties: onboardingPropertiesSchema,
})

export type OnboardingEvent = z.infer<typeof onboardingEventSchema>

/** The exported document a clean-machine check reads. */
export const onboardingExportSchema = z.strictObject({
  formatVersion: z.literal(1),
  exportedAt: z.number().int().nonnegative(),
  events: z.array(onboardingEventSchema),
})

export type OnboardingExport = z.infer<typeof onboardingExportSchema>

/**
 * The storage guard: keeps only a legal key whose value matches that key's
 * schema and carries none of the forbidden shapes. Anything else is dropped,
 * never truncated into something that looks legitimate.
 */
export const sanitizeOnboardingProperties = (raw: unknown): OnboardingProperties => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const source = raw as Record<string, unknown>
  const clean: Record<string, unknown> = {}
  for (const key of ONBOARDING_PROPERTY_KEYS) {
    if (!(key in source)) continue
    const parsed = ONBOARDING_PROPERTY_SCHEMAS[key].safeParse(source[key])
    if (!parsed.success) continue
    if (typeof parsed.data === 'string' && isForbiddenOnboardingValue(parsed.data)) continue
    clean[key] = parsed.data
  }
  return clean as OnboardingProperties
}
