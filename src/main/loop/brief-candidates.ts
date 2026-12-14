import {
  INBOX_CARD_BODY_MAX,
  INBOX_CARD_DEDUPE_MAX,
  INBOX_CARD_META_MAX_BYTES,
  INBOX_CARD_TITLE_MAX,
} from '../../shared/inbox-cards'
import type { Breakdown } from '../../shared/key-commitment'
import type { NewInboxCard } from '../inbox/inbox-card-store'

/**
 * Pre-meeting brief candidates, a pure port of Agent Desk's briefs.py
 * (generate_briefs, brief_lines) minus its research-history lines: Ask
 * threads are in-memory here, so there is no history store to read. The
 * builder only assembles bounded card inputs; it files nothing, reads
 * nothing and calls no model. A meeting earns a card only when an
 * actionable line exists beyond its attendee line, and at most one card
 * per meeting ever is enforced by the caller's any-status dedupe check.
 */

/** One hour of lead, in milliseconds. */
export const BRIEF_LEAD_MS = 3_600_000
export const BRIEF_CANDIDATE_CAP = 6
export const BRIEF_SOURCES = ['calendar', 'commitments'] as const

export interface BriefEvent {
  readonly uid: string
  readonly summary: string
  readonly startsAt: number
  readonly attendees: number
  readonly attendeeNames: readonly string[]
}

export interface BriefCandidate {
  readonly meetingId: string
  readonly startsAt: number
  readonly lines: readonly string[]
  readonly card: NewInboxCard
}

const nameMatches = (names: readonly string[], text: string): boolean => {
  const lowered = text.toLowerCase()
  return names.some((name) => name.length > 2 && lowered.includes(name.toLowerCase()))
}

const localTime = (epochMs: number): string => {
  const date = new Date(epochMs)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * Join lines under the body cap by construction: whole lines while they
 * fit, then the next line clipped to whatever room is left, never more.
 */
const boundedBody = (lines: readonly string[]): string => {
  let body = ''
  for (const line of lines) {
    const candidate = body === '' ? line : `${body}\n${line}`
    if (candidate.length <= INBOX_CARD_BODY_MAX) {
      body = candidate
      continue
    }
    const room = INBOX_CARD_BODY_MAX - (body === '' ? 0 : body.length + 1)
    if (room > 0) body = body === '' ? line.slice(0, room) : `${body}\n${line.slice(0, room)}`
    break
  }
  return body
}

export const buildBriefCandidates = (input: {
  readonly now: number
  readonly events: readonly BriefEvent[]
  /** The event's own newest real breakdown, or null when none is cached. */
  readonly breakdownForEvent: (event: BriefEvent) => Breakdown | null | undefined
  /** Every cached breakdown; fallback payloads are ignored here. */
  readonly allBreakdowns: readonly Breakdown[]
  /** Checked state by subtask position for one event. */
  readonly checksForEvent: (event: BriefEvent) => ReadonlyMap<number, boolean>
  /** Active owner commitment texts. */
  readonly ownerCommitmentTexts: readonly string[]
  /** True when a brief card for this meeting already exists, any status. */
  readonly hasBrief: (meetingId: string) => boolean
  readonly leadMs?: number | undefined
  readonly cap?: number | undefined
}): BriefCandidate[] => {
  const leadMs = input.leadMs ?? BRIEF_LEAD_MS
  const cap = input.cap ?? BRIEF_CANDIDATE_CAP
  const realBreakdowns = input.allBreakdowns.filter((breakdown) => !breakdown.fallback)
  const upcoming = [...input.events]
    .filter((event) => event.startsAt >= input.now && event.startsAt <= input.now + leadMs)
    .sort((a, b) => a.startsAt - b.startsAt || (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0))
  const candidates: BriefCandidate[] = []
  for (const event of upcoming) {
    if (candidates.length >= cap) break
    const meetingId = event.uid
    if (meetingId.length === 0 || input.hasBrief(meetingId)) continue
    const dedupeKey = `brief:${meetingId}`
    if (dedupeKey.length > INBOX_CARD_DEDUPE_MAX) continue
    const meta = { meetingId, sources: [...BRIEF_SOURCES] }
    if (new TextEncoder().encode(JSON.stringify(meta)).length > INBOX_CARD_META_MAX_BYTES) continue

    const names = event.attendeeNames.map((name) => name.trim()).filter((name) => name !== '')
    const attendeeLine =
      names.length > 0
        ? `Attendees: ${names.join(', ')}`
        : event.attendees > 0
          ? `Attendees: ${event.attendees} people`
          : null

    const actionable: string[] = []
    const seen = new Set<string>()
    const push = (line: string): void => {
      if (line === '' || seen.has(line)) return
      seen.add(line)
      actionable.push(line)
    }

    const own = input.breakdownForEvent(event)
    if (own !== null && own !== undefined && !own.fallback) {
      const checks = input.checksForEvent(event)
      own.subtasks.forEach((text, idx) => {
        if (checks.get(idx) !== true) push(`Open commitment: ${text}`)
      })
    }
    for (const breakdown of realBreakdowns) {
      for (const followup of breakdown.followups) {
        const text = followup.text.trim()
        if (text !== '' && nameMatches(names, text)) push(`Follow-up chip: ${text}`)
      }
    }
    for (const text of input.ownerCommitmentTexts) {
      const trimmed = text.trim()
      if (trimmed !== '' && nameMatches(names, trimmed)) push(`Owner commitment: ${trimmed}`)
    }

    if (actionable.length === 0) continue
    const lines = attendeeLine === null ? actionable : [attendeeLine, ...actionable]
    const title = (event.summary.trim() || 'Untitled event').slice(0, INBOX_CARD_TITLE_MAX)
    candidates.push({
      meetingId,
      startsAt: event.startsAt,
      lines,
      card: {
        kind: 'brief',
        origin: `Before your ${localTime(event.startsAt)} meeting.`,
        title,
        body: boundedBody(lines),
        actionLabel: 'Got it',
        windowHours: 4,
        dedupeKey,
        meta,
      },
    })
  }
  return candidates
}
