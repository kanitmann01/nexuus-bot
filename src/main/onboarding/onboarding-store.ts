import { randomUUID } from 'node:crypto'
import {
  ONBOARDING_EVENT_SCHEMA_VERSION,
  ONBOARDING_EVENT_STEPS,
  ONBOARDING_ONCE_EVENTS,
  type OnboardingEvent,
  type OnboardingExport,
  type OnboardingProperties,
  type OnboardingRecordRequest,
  onboardingEventNameSchema,
  onboardingEventSchema,
  onboardingExportSchema,
  sanitizeOnboardingProperties,
} from '../../shared/onboarding'
import type { DatabaseHandle } from '../database/database'

/** One recorded event, as the export document writes it. */
export interface OnboardingRecordOutcome {
  readonly recorded: boolean
}

export interface OnboardingLog {
  readonly sessionId: string
  record(request: OnboardingRecordRequest): OnboardingRecordOutcome
  export(): { readonly json: string; readonly count: number }
}

interface StoredRow {
  readonly id: string
  readonly schema_version: number
  readonly ts: number
  readonly session_id: string
  readonly event_name: string
  readonly step_id: string
  readonly properties: string
}

export interface OnboardingLogOptions {
  readonly database: Pick<DatabaseHandle, 'sqlite'>
  /** One id per app run; events from earlier runs keep theirs. */
  readonly sessionId?: string
  readonly now?: () => number
  readonly newId?: () => string
}

/**
 * The only writer of onboarding events: the local SQLite table. It stamps the
 * session and clock, derives the step from the event name, keeps "first"
 * events unique, and re-sanitizes properties on both write and read.
 */
export const createOnboardingLog = ({
  database,
  sessionId = randomUUID(),
  now = Date.now,
  newId = randomUUID,
}: OnboardingLogOptions): OnboardingLog => {
  const alreadyRecorded = (eventName: string): boolean =>
    database.sqlite
      .prepare('SELECT 1 AS one FROM onboarding_events WHERE event_name = ? LIMIT 1')
      .get(eventName) !== undefined

  const record = (request: OnboardingRecordRequest): OnboardingRecordOutcome => {
    if (ONBOARDING_ONCE_EVENTS.has(request.eventName) && alreadyRecorded(request.eventName)) {
      return { recorded: false }
    }
    const properties = sanitizeOnboardingProperties(request.properties)
    database.sqlite
      .prepare(
        `INSERT INTO onboarding_events
           (id, schema_version, ts, session_id, event_name, step_id, properties)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        newId(),
        ONBOARDING_EVENT_SCHEMA_VERSION,
        now(),
        sessionId,
        request.eventName,
        ONBOARDING_EVENT_STEPS[request.eventName],
        JSON.stringify(properties),
      )
    return { recorded: true }
  }

  /**
   * Reads every row back through the contract. A row that no longer parses
   * (a schema bump, a hand-edited database) is skipped rather than exported
   * as if it were valid.
   */
  const readEvents = (): OnboardingEvent[] => {
    const rows = database.sqlite
      .prepare(
        `SELECT id, schema_version, ts, session_id, event_name, step_id, properties
           FROM onboarding_events ORDER BY ts ASC, id ASC`,
      )
      .all() as StoredRow[]
    return rows.flatMap((row) => {
      const eventName = onboardingEventNameSchema.safeParse(row.event_name)
      if (!eventName.success) return []
      let properties: OnboardingProperties
      try {
        properties = sanitizeOnboardingProperties(JSON.parse(row.properties))
      } catch {
        return []
      }
      const parsed = onboardingEventSchema.safeParse({
        schemaVersion: row.schema_version,
        ts: row.ts,
        sessionId: row.session_id,
        eventName: eventName.data,
        // The step is derived from the name, never trusted from the row.
        stepId: ONBOARDING_EVENT_STEPS[eventName.data],
        properties,
      })
      return parsed.success ? [parsed.data] : []
    })
  }

  return {
    sessionId,
    record,
    export() {
      const events = readEvents()
      const payload: OnboardingExport = onboardingExportSchema.parse({
        formatVersion: 1,
        exportedAt: now(),
        events,
      })
      return { json: JSON.stringify(payload, null, 2), count: events.length }
    },
  }
}
