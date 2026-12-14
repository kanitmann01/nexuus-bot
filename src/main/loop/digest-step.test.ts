// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createActivityRecorder, listActivity } from '../activity/activity-store'
import type { CalendarEvent } from '../calendar/calendar-file'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { getLatestDigest } from '../database/digest-repository'
import { AgentLoop } from './agent-loop'
import { createDigestStep, STEP_ORDER_DIGEST } from './digest-step'

const directories: string[] = []
const handles: DatabaseHandle[] = []

const freshDb = (): DatabaseHandle => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-digest-step-'))
  directories.push(dir)
  const database = openDatabase(join(dir, 'app'))
  handles.push(database)
  return database
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const NOW = new Date(2026, 5, 1, 12, 0, 0).getTime()
const DAY_MS = 24 * 3_600_000
const HOUR_MS = 3_600_000

const SUBJECT = 'SECRET-SUBJECT-XYZ'
const SENDER = 'SECRET-SENDER-XYZ'
const BODY = 'SECRET-BODY-XYZ'
const PATH = '/SECRET/PATH-XYZ/folder'

const meeting = (overrides: Partial<CalendarEvent> = {}): CalendarEvent => ({
  uid: 'meet-1',
  summary: 'Budget review',
  startsAt: NOW + HOUR_MS,
  endsAt: NOW + 2 * HOUR_MS,
  location: null,
  allDay: false,
  attendees: 1,
  attendeeNames: [],
  ...overrides,
})

const calendarOk =
  (events: readonly CalendarEvent[]) =>
  async (): Promise<{ connected: boolean; events: readonly CalendarEvent[] }> => ({
    connected: true,
    events,
  })

const seedCard = (database: DatabaseHandle, id: string, title: string, body: string) => {
  database.sqlite
    .prepare(
      `INSERT INTO inbox_cards (id, kind, origin, title, body, action_label, status, created_at)
       VALUES (?, 'mail', 'mail', ?, ?, 'Open', 'waiting', ?)`,
    )
    .run(id, title, body, NOW - 1000)
}

const seedActivity = (
  database: DatabaseHandle,
  id: string,
  action: string,
  target: string,
  ts: number,
  routine = false,
) => {
  database.sqlite
    .prepare(
      `INSERT INTO activity_events (id, ts, kind, action, target, status, routine)
       VALUES (?, ?, 'Mail', ?, ?, 'ok', ?)`,
    )
    .run(id, ts, action, target, routine ? 1 : 0)
}

const seedFeedback = (
  database: DatabaseHandle,
  id: string,
  action: string,
  itemId: string,
  ts: number,
) => {
  database.sqlite
    .prepare(
      `INSERT INTO feedback_events (id, kind, action, item_id, proposal_id, created_at)
       VALUES (?, 'decision', ?, ?, ?, ?)`,
    )
    .run(id, action, itemId, `proposal-${id}`, ts)
}

const digestCount = (database: DatabaseHandle): number =>
  (
    database.sqlite.prepare('SELECT count(*) AS count FROM agent_digest').get() as {
      count: number
    }
  ).count

const pad2 = (value: number): string => String(value).padStart(2, '0')
const hhmm = (ts: number): string => {
  const date = new Date(ts)
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

describe('digest step', () => {
  it('sits at order 350 and writes one row with all four lines', async () => {
    const database = freshDb()
    seedCard(database, 'card-1', SUBJECT, BODY)
    seedCard(database, 'card-2', 'Another card', 'more')
    seedActivity(database, 'a1', 'file', PATH, NOW - 5000)
    seedFeedback(database, 'f1', 'accept', SENDER, NOW - 4000)
    seedActivity(database, 'a2', 'pass', 'agent-loop', NOW - 3000, true)

    const step = createDigestStep({
      database,
      isSampleActive: () => false,
      lastSteps: () => [
        { name: 'sources', ok: true, ms: 3, note: '' },
        { name: 'recommend', ok: false, ms: 1, note: 'boom' },
        { name: 'digest', ok: true, ms: 0, note: '' },
      ],
      readCalendarEvents: calendarOk([meeting()]),
    })
    expect(step.name).toBe('digest')
    expect(step.order).toBe(STEP_ORDER_DIGEST)
    expect(STEP_ORDER_DIGEST).toBe(350)

    const outcome = await step.run({ now: NOW })
    expect(outcome).toEqual({ wrote: 1, inbox: 2, changes: 2 })

    const stored = getLatestDigest(database.sqlite)
    expect(stored?.day).toBe('2026-06-01')
    expect(stored?.writtenAt).toBe(NOW)
    expect(stored?.text).toContain('Desk digest for 2026-06-01.')
    expect(stored?.text).toContain('Pass: sources ok, recommend failed.')
    expect(stored?.text).not.toContain('digest ok')
    expect(stored?.text).toContain('Inbox: 2 waiting.')
    expect(stored?.text).toContain('Changes since the last digest: 2 (accept, file).')
    expect(stored?.text).toContain(`Next up: ${hhmm(NOW + HOUR_MS)} Budget review.`)
    expect(digestCount(database)).toBe(1)
  })

  it('never lets mail subject, sender, body or path into the text, but meeting subjects appear', async () => {
    const database = freshDb()
    seedCard(database, 'card-1', SUBJECT, BODY)
    seedActivity(database, 'a1', 'file', PATH, NOW - 5000)
    seedFeedback(database, 'f1', 'accept', `to:${SENDER} ${SUBJECT}`, NOW - 4000)

    const step = createDigestStep({
      database,
      isSampleActive: () => false,
      lastSteps: () => [],
      readCalendarEvents: calendarOk([meeting({ summary: 'Planning with Ada' })]),
    })
    await step.run({ now: NOW })
    const text = getLatestDigest(database.sqlite)?.text ?? ''
    for (const sentinel of [SUBJECT, SENDER, BODY, PATH]) {
      expect(text).not.toContain(sentinel)
    }
    expect(text).toContain('Planning with Ada')
    expect(text).toContain('(accept, file)')
  })

  it('same-day rerun replaces the row and counts only since the previous write', async () => {
    const database = freshDb()
    const step = createDigestStep({
      database,
      isSampleActive: () => false,
      lastSteps: () => [],
      readCalendarEvents: calendarOk([]),
    })
    await step.run({ now: NOW })
    expect(getLatestDigest(database.sqlite)?.text).toContain('Changes since the last digest: none.')

    seedActivity(database, 'a1', 'file', 'somewhere', NOW + 1000)
    await step.run({ now: NOW + 2000 })
    expect(digestCount(database)).toBe(1)
    expect(getLatestDigest(database.sqlite)?.writtenAt).toBe(NOW + 2000)
    expect(getLatestDigest(database.sqlite)?.text).toContain(
      'Changes since the last digest: 1 (file).',
    )

    await step.run({ now: NOW + 3000 })
    expect(digestCount(database)).toBe(1)
    expect(getLatestDigest(database.sqlite)?.text).toContain('Changes since the last digest: none.')
  })

  it('multi-day gap counts changes since the previous writtenAt', async () => {
    const database = freshDb()
    const step = createDigestStep({
      database,
      isSampleActive: () => false,
      lastSteps: () => [],
      readCalendarEvents: calendarOk([]),
    })
    seedActivity(database, 'before', 'accept', 'x', NOW - 1000)
    await step.run({ now: NOW })
    expect(getLatestDigest(database.sqlite)?.text).toContain('1 (accept)')

    seedActivity(database, 'gap', 'dismiss', 'y', NOW + DAY_MS)
    await step.run({ now: NOW + 2 * DAY_MS })
    const stored = getLatestDigest(database.sqlite)
    expect(stored?.day).toBe('2026-06-03')
    expect(stored?.text).toContain('Changes since the last digest: 1 (dismiss).')
    expect(stored?.text).not.toContain('accept')
  })

  it('writes nothing while the sample desk is active', async () => {
    const database = freshDb()
    const step = createDigestStep({
      database,
      isSampleActive: () => true,
      lastSteps: () => [],
      readCalendarEvents: calendarOk([meeting()]),
    })
    expect(await step.run({ now: NOW })).toEqual({ wrote: 0, sample: true })
    expect(getLatestDigest(database.sqlite)).toBeNull()
    expect(digestCount(database)).toBe(0)
  })

  it('a throwing calendar read drops the meetings line but the digest still writes', async () => {
    const database = freshDb()
    const step = createDigestStep({
      database,
      isSampleActive: () => false,
      lastSteps: () => [],
      readCalendarEvents: async () => {
        throw new Error('calendar unreadable')
      },
    })
    expect(await step.run({ now: NOW })).toMatchObject({ wrote: 1 })
    const text = getLatestDigest(database.sqlite)?.text ?? ''
    expect(text).toContain('Inbox: 0 waiting.')
    expect(text).not.toContain('Next up:')
  })

  it('a throwing waiting-count read degrades to zero waiting', async () => {
    const database = freshDb()
    seedCard(database, 'card-1', 'One', 'body')
    const step = createDigestStep({
      database,
      isSampleActive: () => false,
      lastSteps: () => [],
      waitingCount: () => {
        throw new Error('inbox unreadable')
      },
      readCalendarEvents: calendarOk([]),
    })
    await step.run({ now: NOW })
    expect(getLatestDigest(database.sqlite)?.text).toContain('Inbox: 0 waiting.')
  })

  it('stamps a weekday for meetings that are not today and skips all-day and ended ones', async () => {
    const database = freshDb()
    const tomorrow = NOW + DAY_MS + HOUR_MS
    const step = createDigestStep({
      database,
      isSampleActive: () => false,
      lastSteps: () => [],
      readCalendarEvents: calendarOk([
        meeting({
          uid: 'allday',
          summary: 'All day thing',
          allDay: true,
          startsAt: NOW + HOUR_MS,
          endsAt: null,
        }),
        meeting({
          uid: 'ended',
          summary: 'Already ended',
          startsAt: NOW - 3 * HOUR_MS,
          endsAt: NOW - HOUR_MS,
        }),
        meeting({
          uid: 'soon',
          summary: 'Tomorrow sync',
          startsAt: tomorrow,
          endsAt: tomorrow + HOUR_MS,
        }),
      ]),
    })
    await step.run({ now: NOW })
    const text = getLatestDigest(database.sqlite)?.text ?? ''
    const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(tomorrow)
    expect(text).toContain(`Next up: ${weekday} ${hhmm(tomorrow)} Tomorrow sync.`)
    expect(text).not.toContain('All day thing')
    expect(text).not.toContain('Already ended')
  })

  it('a repository write failure fails only this step inside a real pass', async () => {
    const database = freshDb()
    database.sqlite.exec('DROP TABLE agent_digest')
    let loop: AgentLoop
    const digestStep = createDigestStep({
      database,
      isSampleActive: () => false,
      lastSteps: () => loop.status().lastSteps,
      readCalendarEvents: calendarOk([]),
    })
    loop = new AgentLoop({
      database,
      activity: createActivityRecorder({ database }),
      clock: () => NOW,
      steps: [
        { name: 'sources', order: 100, run: () => ({ sources: 1 }) },
        digestStep,
        { name: 'tail', order: 900, run: () => ({ tail: 1 }) },
      ],
    })
    const rows = await loop.runPass()
    expect(rows.map((row) => [row.name, row.ok])).toEqual([
      ['sources', true],
      ['digest', false],
      ['tail', true],
    ])
    const trail = listActivity(database.sqlite, { kind: 'Agent', showRoutine: true, limit: 20 })
    const failed = trail.rows.filter(
      (row) => row.action === 'step-failed' && row.target === 'digest',
    )
    expect(failed).toHaveLength(1)
    expect(trail.rows.some((row) => row.action === 'pass')).toBe(true)
  })

  it('runs inside a real pass and the pass line names the earlier steps next pass', async () => {
    const database = freshDb()
    let now = NOW
    let loop: AgentLoop
    const digestStep = createDigestStep({
      database,
      isSampleActive: () => false,
      lastSteps: () => loop.status().lastSteps,
      readCalendarEvents: calendarOk([]),
    })
    loop = new AgentLoop({
      database,
      activity: createActivityRecorder({ database }),
      clock: () => now,
      steps: [{ name: 'sources', order: 100, run: () => ({ sources: 1 }) }, digestStep],
    })
    await loop.runPass()
    expect(digestCount(database)).toBe(1)
    expect(getLatestDigest(database.sqlite)?.text).toContain('Desk digest for 2026-06-01.')

    now = NOW + HOUR_MS
    await loop.runPass()
    expect(digestCount(database)).toBe(1)
    const text = getLatestDigest(database.sqlite)?.text ?? ''
    expect(text).toContain('Pass: sources ok.')
    expect(text).not.toContain('digest ok')
  })
})
