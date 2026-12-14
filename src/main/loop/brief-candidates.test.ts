// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { Breakdown } from '../../shared/key-commitment'
import { cardBoundsProblem } from '../inbox/inbox-card-store'
import { type BriefEvent, buildBriefCandidates } from './brief-candidates'

const NOW = Date.parse('2026-06-01T12:00:00.000Z')
const HOUR = 3_600_000

const event = (overrides: Partial<BriefEvent> = {}): BriefEvent => ({
  uid: 'evt-1',
  summary: 'Planning with Ada',
  startsAt: NOW + 30 * 60_000,
  attendees: 2,
  attendeeNames: ['Ada Lovelace', 'Ben Hart'],
  ...overrides,
})

const breakdown = (overrides: Partial<Breakdown> = {}): Breakdown => ({
  subtasks: ['Send the agenda'],
  followups: [],
  fallback: false,
  ...overrides,
})

const build = (
  overrides: Partial<Parameters<typeof buildBriefCandidates>[0]> = {},
): ReturnType<typeof buildBriefCandidates> =>
  buildBriefCandidates({
    now: NOW,
    events: [event()],
    breakdownForEvent: () => null,
    allBreakdowns: [],
    checksForEvent: () => new Map(),
    ownerCommitmentTexts: [],
    hasBrief: () => false,
    ...overrides,
  })

describe('buildBriefCandidates lead window', () => {
  it('includes a meeting starting now and one exactly at the lead edge', () => {
    const atNow = build({
      events: [event({ uid: 'now', startsAt: NOW })],
      ownerCommitmentTexts: ['Chase Ada Lovelace about the budget'],
    })
    expect(atNow).toHaveLength(1)
    const atEdge = build({
      events: [event({ uid: 'edge', startsAt: NOW + HOUR })],
      ownerCommitmentTexts: ['Chase Ada Lovelace about the budget'],
    })
    expect(atEdge).toHaveLength(1)
  })

  it('excludes meetings already started or beyond the lead', () => {
    expect(
      build({
        events: [event({ startsAt: NOW - 1 })],
        ownerCommitmentTexts: ['Chase Ada Lovelace about the budget'],
      }),
    ).toHaveLength(0)
    expect(
      build({
        events: [event({ startsAt: NOW + HOUR + 1 })],
        ownerCommitmentTexts: ['Chase Ada Lovelace about the budget'],
      }),
    ).toHaveLength(0)
  })
})

describe('buildBriefCandidates actionable lines', () => {
  it('files nothing for a bare meeting with only an attendee line', () => {
    expect(build()).toHaveLength(0)
    expect(build({ events: [event({ attendeeNames: [], attendees: 0 })] })).toHaveLength(0)
  })

  it('never cites a fallback breakdown, own or followed up', () => {
    const fallback = breakdown({
      subtasks: ['Generic step one'],
      followups: [{ text: 'Ask Ada Lovelace about it', deadline: '' }],
      fallback: true,
    })
    expect(build({ breakdownForEvent: () => fallback, allBreakdowns: [fallback] })).toHaveLength(0)
  })

  it('cites only unchecked subtasks of the real own breakdown', () => {
    const own = breakdown({ subtasks: ['Done already', 'Still open task'] })
    const found = build({
      breakdownForEvent: () => own,
      checksForEvent: () => new Map([[0, true]]),
    })
    expect(found).toHaveLength(1)
    expect(found[0]?.card.body).toContain('Open commitment: Still open task')
    expect(found[0]?.card.body).not.toContain('Done already')
    expect(found[0]?.card.body).toContain('Attendees: Ada Lovelace, Ben Hart')
  })

  it('matches people only on names longer than two characters', () => {
    const shortNamed = event({ uid: 'short', attendeeNames: ['Al'] })
    const followups = breakdown({
      subtasks: [],
      followups: [{ text: 'Send Al the invoice copy', deadline: '' }],
    })
    expect(
      build({
        events: [shortNamed],
        allBreakdowns: [followups],
        ownerCommitmentTexts: ['Ask Al about the invoice'],
      }),
    ).toHaveLength(0)

    const longFollowup = breakdown({
      subtasks: [],
      followups: [{ text: 'Send Ada Lovelace the invoice copy', deadline: '' }],
    })
    const found = build({ allBreakdowns: [longFollowup] })
    expect(found[0]?.card.body).toContain('Follow-up chip: Send Ada Lovelace the invoice copy')
  })

  it('cites owner commitments naming an attendee and skips the rest', () => {
    const found = build({
      ownerCommitmentTexts: ['Email Ada Lovelace the signed copy', 'Water the office plants'],
    })
    expect(found).toHaveLength(1)
    expect(found[0]?.card.body).toContain('Owner commitment: Email Ada Lovelace the signed copy')
    expect(found[0]?.card.body).not.toContain('office plants')
  })

  it('skips a meeting that already has a brief in any status', () => {
    expect(
      build({
        ownerCommitmentTexts: ['Chase Ada Lovelace about the budget'],
        hasBrief: (uid) => uid === 'evt-1',
      }),
    ).toHaveLength(0)
  })

  it('files the card with the brief kind, four hour window and dedupe key', () => {
    const found = build({ ownerCommitmentTexts: ['Chase Ada Lovelace about the budget'] })
    expect(found[0]?.card).toMatchObject({
      kind: 'brief',
      title: 'Planning with Ada',
      actionLabel: 'Got it',
      windowHours: 4,
      dedupeKey: 'brief:evt-1',
      meta: { meetingId: 'evt-1', sources: ['calendar', 'commitments'] },
    })
  })
})

describe('buildBriefCandidates caps and bounds', () => {
  it('caps candidates at six per pass', () => {
    const events = Array.from({ length: 8 }, (_, index) =>
      event({ uid: `evt-${index}`, startsAt: NOW + 10 * 60_000 + index * 60_000 }),
    )
    const found = build({
      events,
      ownerCommitmentTexts: ['Chase Ada Lovelace about the budget'],
    })
    expect(found).toHaveLength(6)
  })

  it('bounds title and body by construction so the card always stores', () => {
    const longText = `Chase Ada Lovelace ${'x'.repeat(3_000)}`
    const found = build({
      events: [event({ summary: 'S'.repeat(500) })],
      ownerCommitmentTexts: [longText, `${longText} again`],
    })
    expect(found).toHaveLength(1)
    expect(found[0]?.card.title.length).toBeLessThanOrEqual(200)
    expect(found[0]?.card.body.length).toBeLessThanOrEqual(4_000)
    expect(cardBoundsProblem(found[0]?.card as never)).toBeNull()
  })
})
