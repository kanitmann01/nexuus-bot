// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { OnboardingExport, OnboardingProperties } from '../../shared/onboarding'
import { sanitizeOnboardingProperties } from '../../shared/onboarding'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createOnboardingLog, type OnboardingLog } from './onboarding-store'

const SESSION = '8f1f7a52-6a5e-4c2b-9b8f-2a1d3c4e5f60'
const NOW = 1_700_000_000_000

let directory: string
let database: DatabaseHandle
let log: OnboardingLog
let sequence: number

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'onboarding-store-'))
  database = openDatabase(directory)
  sequence = 0
  log = createOnboardingLog({
    database,
    sessionId: SESSION,
    now: () => NOW,
    newId: () => `event-${++sequence}`,
  })
})

afterEach(() => {
  database.close()
  rmSync(directory, { recursive: true, force: true })
})

const exported = (): OnboardingExport => JSON.parse(log.export().json) as OnboardingExport

describe('onboarding store', () => {
  it('stores a versioned event with its derived step and bounded properties', () => {
    expect(
      log.record({
        eventName: 'data_validation_result',
        properties: { result: 'invalid', reason: 'malformed' },
      }),
    ).toEqual({ recorded: true })

    expect(exported()).toEqual({
      formatVersion: 1,
      exportedAt: NOW,
      events: [
        {
          schemaVersion: 1,
          ts: NOW,
          sessionId: SESSION,
          eventName: 'data_validation_result',
          stepId: 'data',
          properties: { result: 'invalid', reason: 'malformed' },
        },
      ],
    })
  })

  it('strips forbidden fields and forbidden values before they reach the table', () => {
    log.record({
      eventName: 'first_ask_sent',
      properties: {
        prompt: 'my private question',
        answer: 'the private answer',
        fileName: 'salaries.csv',
        path: 'C:/Users/me/secret.xlsx',
        email: 'person@example.com',
        code: 'SK_LIVE',
        count: -1,
        result: 'ok',
      } as unknown as OnboardingProperties,
    })

    expect(exported().events[0]?.properties).toEqual({ result: 'ok' })
    const row = database.sqlite.prepare('SELECT properties FROM onboarding_events').get() as {
      properties: string
    }
    expect(row.properties).toBe('{"result":"ok"}')
  })

  it('keeps a "first" event once but lets repeatable events repeat', () => {
    expect(log.record({ eventName: 'onboarding_activated' })).toEqual({ recorded: true })
    expect(log.record({ eventName: 'onboarding_activated' })).toEqual({ recorded: false })
    expect(log.record({ eventName: 'arrival_viewed' })).toEqual({ recorded: true })
    expect(log.record({ eventName: 'arrival_viewed' })).toEqual({ recorded: true })

    expect(exported().events.map((event) => event.eventName)).toEqual([
      'onboarding_activated',
      'arrival_viewed',
      'arrival_viewed',
    ])
  })

  it('re-sanitizes stored rows and skips ones that no longer match the contract', () => {
    const insert = database.sqlite.prepare(
      `INSERT INTO onboarding_events
         (id, schema_version, ts, session_id, event_name, step_id, properties)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    insert.run(
      'rogue',
      1,
      5,
      SESSION,
      'first_proposal',
      'proposal',
      JSON.stringify({ result: 'ok', code: 'sk-live', path: 'C:/secret' }),
    )
    insert.run('unknown-name', 1, 6, SESSION, 'not_an_event', 'ask', '{}')
    insert.run('bad-json', 1, 7, SESSION, 'first_approval', 'proposal', 'not json')

    const events = exported().events
    expect(events).toHaveLength(1)
    expect(events[0]?.properties).toEqual({ result: 'ok' })
  })

  it('keeps a legitimate code but drops an AWS key id', () => {
    expect(sanitizeOnboardingProperties({ code: 'ASK_QUEUE_FULL' })).toEqual({
      code: 'ASK_QUEUE_FULL',
    })
    expect(sanitizeOnboardingProperties({ code: 'AKIAIOSFODNN7EXAMPLE' })).toEqual({})
  })

  it('exports only local events, never a forbidden shape', () => {
    log.record({ eventName: 'connection_test_result', properties: { result: 'ok' } })
    log.record({ eventName: 'first_dismissal', properties: { outcome: 'dismissed' } })

    const json = log.export().json
    expect(json).not.toMatch(/@/)
    expect(json).not.toMatch(/[A-Za-z]:[\\/]/)
    expect(json).not.toMatch(/sk-/)
  })
})
