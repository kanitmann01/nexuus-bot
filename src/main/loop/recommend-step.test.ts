// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createActivityRecorder, listActivity } from '../activity/activity-store'
import type { CalendarEvent } from '../calendar/calendar-file'
import { saveBreakdown, setCalendarPath } from '../calendar/calendar-store'
import {
  cacheKeyFor,
  createKeyCommitmentService,
  readCommitmentEvents,
} from '../calendar/commitment'
import { addCommitment } from '../commitment/commitments-store'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createInboxCardsApi } from '../inbox/inbox-card-service'
import { AgentLoop } from './agent-loop'
import { createRecommendStep } from './recommend-step'

const directories: string[] = []
const handles: DatabaseHandle[] = []

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const NOW = Date.parse('2026-06-01T12:00:00.000Z')
const HOUR = 3_600_000

const meeting = (overrides: Partial<CalendarEvent> = {}): CalendarEvent => ({
  uid: 'meet-ada',
  summary: 'Budget review',
  startsAt: NOW + 30 * 60_000,
  endsAt: NOW + 90 * 60_000,
  location: null,
  allDay: false,
  attendees: 2,
  attendeeNames: ['Ada Lovelace'],
  ...overrides,
})

interface Env {
  database: DatabaseHandle
  cards: ReturnType<typeof createInboxCardsApi>
  runRecommend: () => Promise<{ briefs: number } | undefined>
}

const makeEnv = (options: {
  readonly sample?: boolean
  readonly events: readonly CalendarEvent[]
  readonly readCalendarEvents?: NonNullable<
    Parameters<typeof createRecommendStep>[0]['readCalendarEvents']
  >
}): Env => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-recommend-'))
  directories.push(dir)
  const database = openDatabase(join(dir, 'app'))
  handles.push(database)
  const calendarFile = join(dir, 'calendar.json')
  writeFileSync(
    calendarFile,
    JSON.stringify({
      generatedAt: new Date(NOW).toISOString(),
      events: options.events.map((event) => ({
        id: event.uid,
        subject: event.summary,
        start: new Date(event.startsAt).toISOString(),
        end: event.endsAt === null ? null : new Date(event.endsAt).toISOString(),
        attendees: event.attendeeNames,
      })),
    }),
    'utf8',
  )
  setCalendarPath(database, calendarFile)
  const cards = createInboxCardsApi(database, {
    activity: createActivityRecorder({ database }),
    now: () => new Date(NOW),
  })
  const step = createRecommendStep({
    database,
    cards,
    isSampleActive: () => options.sample ?? false,
    ...(options.readCalendarEvents ? { readCalendarEvents: options.readCalendarEvents } : {}),
  })
  return {
    database,
    cards,
    runRecommend: async () => {
      const outcome = await step.run({ now: NOW })
      return outcome as { briefs: number }
    },
  }
}

const seedCompellingMeeting = async (env: Env, target = meeting()): Promise<void> => {
  saveBreakdown(env.database, cacheKeyFor(target), {
    subtasks: ['Checked and done item', 'Send Ada the signed renewal'],
    followups: [{ text: 'Follow up with Ada Lovelace on pricing', deadline: '' }],
    fallback: false,
  })
  const service = createKeyCommitmentService({
    database: env.database,
    model: {
      chat: async () => {
        throw new Error('Unexpected model call')
      },
    },
  })
  const calendar = await readCommitmentEvents({ database: env.database, now: NOW })
  const displayed = await service.read({ ...calendar, now: NOW, mode: 'cache-only' })
  const check = displayed.subtaskChecks[0]?.target
  if (!check) throw new Error('Missing calendar target')
  expect(
    service.toggleCheck({
      ...calendar,
      ...check,
      now: NOW,
      checked: true,
      isActionCurrent: () => true,
    }),
  ).not.toBeNull()
  const added = addCommitment(env.database, {
    text: 'Email Ada Lovelace the renewal draft',
    id: '00000000-0000-4000-8000-000000000001',
    now: NOW,
  })
  expect(added.ok).toBe(true)
}

describe('recommend step brief filing', () => {
  it('files exactly one brief card per meeting ever, across passes and decisions', async () => {
    const env = makeEnv({ events: [meeting()] })
    await seedCompellingMeeting(env)

    saveBreakdown(env.database, cacheKeyFor(meeting()), {
      subtasks: ['Send Ada the signed renewal', 'Checked and done item'],
      followups: [{ text: 'Follow up with Ada Lovelace on pricing', deadline: '' }],
      fallback: false,
    })

    expect(await env.runRecommend()).toEqual({ briefs: 1 })
    const listed = env.cards.list()
    expect(listed.waiting).toHaveLength(1)
    const card = listed.waiting[0] as (typeof listed.waiting)[number]
    expect(card.kind).toBe('brief')
    expect(card.title).toBe('Budget review')
    expect(card.actionLabel).toBe('Got it')
    expect(card.windowHours).toBe(4)
    expect(card.dedupeKey).toBe('brief:meet-ada')
    expect(card.meta).toEqual({
      meetingId: 'meet-ada',
      sources: ['calendar', 'commitments'],
    })
    expect(card.body).toContain('Open commitment: Send Ada the signed renewal')
    expect(card.body).not.toContain('Checked and done item')
    expect(card.body).toContain('Follow-up chip: Follow up with Ada Lovelace on pricing')
    expect(card.body).toContain('Owner commitment: Email Ada Lovelace the renewal draft')

    expect(await env.runRecommend()).toEqual({ briefs: 0 })
    expect(env.cards.list().waiting).toHaveLength(1)

    env.cards.dismiss(card.id)
    expect(await env.runRecommend()).toEqual({ briefs: 0 })
    expect(env.cards.list().waiting).toHaveLength(0)
    expect(env.cards.findByDedupeKeyAnyStatus('brief:meet-ada')?.status).toBe('dismissed')
  })

  it('files nothing for a bare meeting and nothing from a fallback breakdown', async () => {
    const bare = meeting({ uid: 'bare', summary: 'Weekly sync' })
    const fallbackMeeting = meeting({ uid: 'fallback', summary: 'Other sync' })
    const env = makeEnv({ events: [bare, fallbackMeeting] })
    saveBreakdown(env.database, cacheKeyFor(fallbackMeeting), {
      subtasks: ['Prepare the agenda'],
      followups: [],
      fallback: true,
    })
    expect(await env.runRecommend()).toEqual({ briefs: 0 })
    expect(env.cards.list().waiting).toHaveLength(0)
  })

  it('files nothing while the sample desk is active', async () => {
    const env = makeEnv({ events: [meeting()], sample: true })
    await seedCompellingMeeting(env)
    expect(await env.runRecommend()).toEqual({ briefs: 0 })
    expect(env.cards.list().waiting).toHaveLength(0)
  })

  it('a calendar failure fails only this step, never the pass', async () => {
    const env = makeEnv({
      events: [meeting()],
      readCalendarEvents: async () => {
        throw new Error('calendar unreadable')
      },
    })
    let tailRan = false
    const loop = new AgentLoop({
      database: env.database,
      activity: createActivityRecorder({ database: env.database }),
      clock: () => NOW,
      steps: [
        createRecommendStep({
          database: env.database,
          cards: env.cards,
          isSampleActive: () => false,
          readCalendarEvents: async () => {
            throw new Error('calendar unreadable')
          },
        }),
        {
          name: 'tail',
          order: 900,
          run: () => {
            tailRan = true
            return { tail: 1 }
          },
        },
      ],
    })
    const rows = await loop.runPass()
    expect(rows.map((row) => [row.name, row.ok])).toEqual([
      ['recommend', false],
      ['tail', true],
    ])
    expect(tailRan).toBe(true)
    const trail = listActivity(env.database.sqlite, {
      kind: 'Agent',
      showRoutine: true,
      limit: 20,
    })
    expect(
      trail.rows.some(
        (row) => row.action === 'step-failed' && row.target === 'recommend' && !row.routine,
      ),
    ).toBe(true)
    expect(trail.rows.some((row) => row.action === 'pass')).toBe(true)
  })
})

describe('recommend step window', () => {
  it('ignores meetings more than an hour out', async () => {
    const late = meeting({ startsAt: NOW + HOUR + 60_000, endsAt: NOW + 2 * HOUR })
    const env = makeEnv({ events: [late] })
    await seedCompellingMeeting(env, late)
    expect(await env.runRecommend()).toEqual({ briefs: 0 })
  })
})
