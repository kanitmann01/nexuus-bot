// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelChatOutcome } from '../../shared/model'
import { addCommitment } from '../commitment/commitments-store'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createModelCallLedger } from '../model/model-call-ledger'
import { createModelClient, type ModelCallRequest } from '../model/model-client'
import type { CalendarEvent } from './calendar-file'
import { cachedBreakdown } from './calendar-store'
import {
  breakdownPrompt,
  cacheKeyFor,
  createKeyCommitmentService,
  parseBreakdown,
  pickKeyEvent,
} from './commitment'

const at = (hour: number, minute = 0): number => new Date(2026, 11, 13, hour, minute).getTime()
const NOW = at(9)

const event = (overrides: Partial<CalendarEvent> = {}): CalendarEvent => ({
  uid: 'evt-1',
  summary: 'Budget review',
  startsAt: at(10),
  endsAt: at(11),
  location: 'Room Secretlocation',
  allDay: false,
  attendees: 3,
  attendeeNames: ['Ada Lovelace', 'Grace Hopper'],
  ...overrides,
})

const directories: string[] = []
const handles: DatabaseHandle[] = []

const freshDir = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-key-commitment-'))
  directories.push(directory)
  return directory
}
const open = (directory: string): DatabaseHandle => {
  const handle = openDatabase(directory)
  handles.push(handle)
  return handle
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const goodJson = JSON.stringify({
  subtasks: ['Read the budget pack', 'Prepare the variance questions', 'Decide the ask'],
  followups: [{ text: 'Send the agreed numbers', deadline: 'tomorrow' }],
})

const modelReturning = (text: string) =>
  vi.fn(
    async (_request: ModelCallRequest): Promise<ModelChatOutcome> => ({
      ok: true,
      data: { text, model: 'fake' },
    }),
  )
const modelFailing = () =>
  vi.fn(
    async (): Promise<ModelChatOutcome> => ({
      ok: false,
      error: { kind: 'network', message: 'offline' },
    }),
  )

describe('pickKeyEvent', () => {
  it('picks the earliest timed meeting today that has not ended, with grace', () => {
    const endedLongAgo = event({ uid: 'old', startsAt: at(6), endsAt: at(7) })
    const inGrace = event({ uid: 'grace', startsAt: at(8), endsAt: at(8, 50) })
    const later = event({ uid: 'later' })
    expect(pickKeyEvent([later, endedLongAgo, inGrace], NOW)?.uid).toBe('grace')
    expect(pickKeyEvent([endedLongAgo, later], NOW)?.uid).toBe('later')
  })

  it('never picks an all-day event, even the earliest one', () => {
    const allDay = event({ uid: 'allday', allDay: true, startsAt: at(0), endsAt: at(23) })
    const timed = event({ uid: 'timed' })
    expect(pickKeyEvent([allDay, timed], NOW)?.uid).toBe('timed')
    expect(pickKeyEvent([allDay], NOW)).toBeNull()
  })

  it('ignores meetings from other days and returns null for an empty day', () => {
    const tomorrow = event({ uid: 'tmw', startsAt: at(10) + 86_400_000 })
    expect(pickKeyEvent([tomorrow], NOW)).toBeNull()
    expect(pickKeyEvent([], NOW)).toBeNull()
  })
})

describe('breakdownPrompt privacy', () => {
  it('sends subject, local time and attendee count only', () => {
    const prompt = breakdownPrompt(event())
    expect(prompt).toContain('Budget review')
    expect(prompt).toContain('10:00-11:00')
    expect(prompt).toContain('3 attendees')
    expect(prompt).not.toContain('Ada Lovelace')
    expect(prompt).not.toContain('Grace Hopper')
    expect(prompt).not.toContain('Secretlocation')
    expect(prompt).not.toContain('mail')
  })
})

describe('parseBreakdown', () => {
  it('bounds subtasks and follow-ups and tolerates code fences', () => {
    const text =
      '```json\n' +
      JSON.stringify({
        subtasks: [' one ', 'two', 'three', 'four-extra'],
        followups: [
          { text: 'Send numbers', deadline: 'tomorrow' },
          { text: 'Book review', deadline: '' },
          { text: 'third extra', deadline: '' },
        ],
      }) +
      '\n```'
    const parsed = parseBreakdown(text)
    expect(parsed.fallback).toBe(false)
    expect(parsed.subtasks).toEqual(['one', 'two', 'three'])
    expect(parsed.followups).toEqual([
      { text: 'Send numbers', deadline: 'tomorrow' },
      { text: 'Book review', deadline: '' },
    ])
  })

  it('falls back on bad JSON and on JSON with no usable subtask', () => {
    expect(parseBreakdown('not json at all').fallback).toBe(true)
    const empty = parseBreakdown(JSON.stringify({ subtasks: ['   '], followups: [] }))
    expect(empty.fallback).toBe(true)
    expect(empty.subtasks).toHaveLength(3)
  })
})

describe('key commitment service', () => {
  it('generates once, caches, and a cache hit makes no new model call', async () => {
    const db = open(freshDir())
    const chat = modelReturning(goodJson)
    const service = createKeyCommitmentService({ database: db, model: { chat } })
    const first = await service.read({ connected: true, events: [event()], now: NOW })
    expect(first.breakdown?.fallback).toBe(false)
    expect(first.subtaskChecks.map((item) => item.checked)).toEqual([false, false, false])
    expect(first.followupChecks).toEqual([
      { idx: 3, text: 'Send the agreed numbers', deadline: 'tomorrow', checked: false },
    ])
    expect(first.entries.filter((entry) => entry.source === 'calendar')).toHaveLength(4)
    expect(chat).toHaveBeenCalledTimes(1)
    expect(chat.mock.calls[0]?.[0].purpose).toBe('calendar')

    const second = await service.read({ connected: true, events: [event()], now: NOW })
    expect(second.breakdown).toEqual(first.breakdown)
    expect(chat).toHaveBeenCalledTimes(1)
  })

  it('writes the ledger row (purpose calendar) before egress', async () => {
    const db = open(freshDir())
    let purposeAtEgress: string | undefined
    let outcomeAtEgress: string | undefined
    const fetchMock = vi.fn(async () => {
      const row = db.sqlite
        .prepare("SELECT purpose, outcome FROM model_calls WHERE purpose = 'calendar'")
        .get() as { purpose: string; outcome: string } | undefined
      purposeAtEgress = row?.purpose
      outcomeAtEgress = row?.outcome
      return new Response(JSON.stringify({ choices: [{ message: { content: goodJson } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    const client = createModelClient({
      readConfig: () => ({ baseUrl: 'http://127.0.0.1:9/v1', model: 'fake', apiKey: null }),
      fetch: fetchMock as unknown as typeof fetch,
      timeoutMs: 5_000,
      ledger: createModelCallLedger(db),
    })
    const service = createKeyCommitmentService({ database: db, model: client })
    const read = await service.read({ connected: true, events: [event()], now: NOW })
    expect(read.breakdown?.fallback).toBe(false)
    expect(purposeAtEgress).toBe('calendar')
    expect(outcomeAtEgress).toBe('in_progress')
    const rows = db.sqlite
      .prepare("SELECT purpose, outcome FROM model_calls WHERE purpose = 'calendar'")
      .all() as { purpose: string; outcome: string }[]
    expect(rows).toEqual([{ purpose: 'calendar', outcome: 'complete' }])
  })

  it('offline fallback is untracked, uncached, and retried on the next read', async () => {
    const db = open(freshDir())
    const chat = modelFailing()
    const service = createKeyCommitmentService({ database: db, model: { chat } })
    const first = await service.read({ connected: true, events: [event()], now: NOW })
    expect(first.breakdown?.fallback).toBe(true)
    expect(first.subtaskChecks).toEqual([])
    expect(first.entries.filter((entry) => entry.source === 'calendar')).toEqual([])
    expect(cachedBreakdown(db, cacheKeyFor(event()))).toBeNull()
    expect(
      service.toggleCheck({ eventId: 'evt-1', idx: 0, checked: true, now: NOW, events: [event()] }),
    ).toBe(false)

    const second = await service.read({ connected: true, events: [event()], now: NOW })
    expect(second.breakdown?.fallback).toBe(true)
    // A second call proves the fallback was never cached.
    expect(chat).toHaveBeenCalledTimes(2)
  })

  it('bad JSON from the model also falls back and is not cached', async () => {
    const db = open(freshDir())
    const chat = modelReturning('The meeting is about budgets, trust me.')
    const service = createKeyCommitmentService({ database: db, model: { chat } })
    const read = await service.read({ connected: true, events: [event()], now: NOW })
    expect(read.breakdown?.fallback).toBe(true)
    expect(cachedBreakdown(db, cacheKeyFor(event()))).toBeNull()
    expect(chat).toHaveBeenCalledTimes(1)
  })

  it('checks persist across a restart and a cached breakdown works offline', async () => {
    const directory = freshDir()
    const first = open(directory)
    const service = createKeyCommitmentService({
      database: first,
      model: { chat: modelReturning(goodJson) },
    })
    await service.read({ connected: true, events: [event()], now: NOW })
    expect(
      service.toggleCheck({ eventId: 'evt-1', idx: 0, checked: true, now: NOW, events: [event()] }),
    ).toBe(true)
    expect(
      service.toggleCheck({ eventId: 'evt-1', idx: 3, checked: true, now: NOW, events: [event()] }),
    ).toBe(true)
    first.close()
    handles.splice(handles.indexOf(first), 1)

    const reopened = open(directory)
    const offline = createKeyCommitmentService({
      database: reopened,
      model: { chat: modelFailing() },
    })
    const read = await offline.read({ connected: true, events: [event()], now: NOW })
    expect(read.breakdown?.fallback).toBe(false)
    expect(read.subtaskChecks[0]?.checked).toBe(true)
    expect(read.followupChecks[0]?.checked).toBe(true)
    // Uncheck persists too.
    expect(
      offline.toggleCheck({
        eventId: 'evt-1',
        idx: 0,
        checked: false,
        now: NOW,
        events: [event()],
      }),
    ).toBe(true)
    const again = await offline.read({ connected: true, events: [event()], now: NOW })
    expect(again.subtaskChecks[0]?.checked).toBe(false)
  })

  it('a subject change makes a new breakdown and checks follow position', async () => {
    const db = open(freshDir())
    const chat = modelReturning(goodJson)
    const service = createKeyCommitmentService({ database: db, model: { chat } })
    await service.read({ connected: true, events: [event()], now: NOW })
    expect(
      service.toggleCheck({ eventId: 'evt-1', idx: 1, checked: true, now: NOW, events: [event()] }),
    ).toBe(true)

    const moved = event({ summary: 'Budget review (rescheduled)' })
    const read = await service.read({ connected: true, events: [moved], now: NOW })
    expect(chat).toHaveBeenCalledTimes(2)
    // Position 1 was checked under the old cache key and follows the position.
    expect(read.subtaskChecks[1]?.checked).toBe(true)
  })

  it('one generation per cache key is in flight at a time', async () => {
    const db = open(freshDir())
    let release: (outcome: ModelChatOutcome) => void = () => undefined
    const chat = vi.fn(
      () =>
        new Promise<ModelChatOutcome>((resolve) => {
          release = resolve
        }),
    )
    const service = createKeyCommitmentService({ database: db, model: { chat } })
    const first = service.read({ connected: true, events: [event()], now: NOW })
    const second = service.read({ connected: true, events: [event()], now: NOW })
    release({ ok: true, data: { text: goodJson, model: 'fake' } })
    const [a, b] = await Promise.all([first, second])
    expect(a.breakdown?.fallback).toBe(false)
    expect(b.breakdown).toEqual(a.breakdown)
    expect(chat).toHaveBeenCalledTimes(1)
  })

  it('brief section reads cache only: absent without one, open items with one', async () => {
    const db = open(freshDir())
    const chat = modelReturning(goodJson)
    const service = createKeyCommitmentService({ database: db, model: { chat } })
    expect(service.briefSection({ events: [event()], now: NOW })).toBeUndefined()
    expect(chat).not.toHaveBeenCalled()

    await service.read({ connected: true, events: [event()], now: NOW })
    expect(
      service.toggleCheck({ eventId: 'evt-1', idx: 0, checked: true, now: NOW, events: [event()] }),
    ).toBe(true)
    addCommitment(db, {
      text: 'Book the review',
      id: '11111111-1111-4111-8111-111111111111',
      now: NOW,
    })

    const section = service.briefSection({ events: [event()], now: NOW })
    expect(section).toEqual({
      meetingUid: 'evt-1',
      meetingSummary: 'Budget review',
      meetingStartsAt: at(10),
      tracked: true,
      openItems: ['Prepare the variance questions', 'Decide the ask', 'Send the agreed numbers'],
      ownerOpenCount: 1,
    })
    // The brief section made no model call of its own.
    expect(chat).toHaveBeenCalledTimes(1)
  })

  it('negative control: a fallback never enters the unified list or brief section', async () => {
    const db = open(freshDir())
    const service = createKeyCommitmentService({ database: db, model: { chat: modelFailing() } })
    const read = await service.read({ connected: true, events: [event()], now: NOW })
    expect(read.entries.some((entry) => entry.source === 'calendar')).toBe(false)
    expect(service.briefSection({ events: [event()], now: NOW })).toBeUndefined()
  })

  it('no key meeting still lists owner commitments, calendar first when both exist', async () => {
    const db = open(freshDir())
    const service = createKeyCommitmentService({
      database: db,
      model: { chat: modelReturning(goodJson) },
    })
    addCommitment(db, {
      text: 'First owner item',
      id: '11111111-1111-4111-8111-111111111111',
      now: 1,
    })
    addCommitment(db, {
      text: 'Newest owner item',
      id: '22222222-2222-4222-8222-222222222222',
      now: 2,
    })

    const empty = await service.read({ connected: false, events: [], now: NOW })
    expect(empty.meeting).toBeNull()
    expect(empty.ownerCommitments.map((row) => row.text)).toEqual([
      'Newest owner item',
      'First owner item',
    ])

    const full = await service.read({ connected: true, events: [event()], now: NOW })
    expect(full.entries[0]?.source).toBe('calendar')
    expect(full.entries.filter((entry) => entry.source === 'owner')).toHaveLength(2)
  })
})
