import { createHash } from 'node:crypto'
import type { NewInboxCard } from '../inbox/inbox-card-store'
import type { MailMessage } from './mail-core'

/**
 * Pure mail follow-through selection, ported from the Agent Desk mail core
 * with the ticket's daily-digest-key deviation. Everything here works on
 * header records only (`MailMessage` has no body field) and on hashed
 * thread keys wherever a key leaves the card body: dedupe keys never carry
 * a subject, a sender or a path. No model call exists in this module.
 */

export const MAIL_DIGEST_WINDOW_MS = 24 * 60 * 60_000
export const MAIL_FOLLOW_UP_AGE_MS = 2 * 24 * 60 * 60_000

/** Bounded digest display: past this many lines the card names the remainder. */
export const MAIL_DIGEST_MAX_LINES = 20

const SUBJECT_MAX = 120
const SENDER_MAX = 80
const TITLE_MAX = 200

export const sha256Hex = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex')

const threadKeyOf = (thread: string): string => thread.trim() || '(no subject)'

const clip = (value: string, max: number): string =>
  value.length <= max ? value : `${value.slice(0, max - 3).trimEnd()}...`

/**
 * The bare address inside a From-style value, normalized for comparison:
 * angle brackets win when present, surrounding whitespace is trimmed and
 * the result is lowercased. A display name never participates.
 */
export const senderAddress = (from: string): string => {
  const match = /<([^<>]+)>/.exec(from ?? '')
  return (match ? (match[1] as string) : (from ?? '')).trim().toLowerCase()
}

/**
 * The configured own address for comparison: the same extraction as
 * `senderAddress`, so `"Jane Doe <JANE@example.com>"` in Settings and a
 * bare `jane@example.com` From header compare equal. Empty means off.
 */
export const normalizeMailSelfAddress = (raw: string | null | undefined): string =>
  senderAddress(raw ?? '')

/** Whether any observed message is outbound (From is the configured self). */
export const hasObservedOutbound = (
  messages: readonly MailMessage[],
  selfAddress: string | null | undefined,
): boolean => {
  const self = normalizeMailSelfAddress(selfAddress)
  return self !== '' && messages.some((message) => senderAddress(message.sender) === self)
}

/** The local calendar day of an instant, `YYYY-MM-DD` in the user's timezone. */
export const localDayKey = (nowMs: number): string => {
  const date = new Date(nowMs)
  const pad = (part: number): string => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * The one digest per active set per local day. The set is hashed, never
 * spelled out, so a dedupe key carries no subject text.
 */
export const mailDigestDedupeKey = (dayKey: string, sortedThreadKeys: readonly string[]): string =>
  `mail:digest:${dayKey}:${sha256Hex([...sortedThreadKeys].sort().join('\n'))}`

/** The one follow-up per thread, ever, keyed on the hashed thread only. */
export const mailFollowUpDedupeKey = (threadKey: string): string =>
  `mail:followup:${sha256Hex(threadKey)}`

const formatAge = (latestTsSec: number, nowMs: number): string => {
  const diffMs = nowMs - latestTsSec * 1000
  if (diffMs < 60_000) return 'just now'
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)}m ago`
  if (diffMs < 86_400_000) return `${Math.floor(diffMs / 3_600_000)}h ago`
  return `${Math.floor(diffMs / 86_400_000)}d ago`
}

interface ThreadSummary {
  readonly key: string
  readonly latest: MailMessage
  readonly count: number
}

/** Newest message and message count per unhandled thread, key-sorted. */
const threadSummaries = (
  messages: readonly MailMessage[],
  handledThreads: ReadonlySet<string>,
): ThreadSummary[] => {
  const groups = new Map<string, { latest: MailMessage; count: number }>()
  for (const message of messages) {
    const key = threadKeyOf(message.thread)
    const current = groups.get(key)
    if (current === undefined) {
      groups.set(key, { latest: message, count: 1 })
    } else {
      groups.set(key, {
        latest: message.dateTs > current.latest.dateTs ? message : current.latest,
        count: current.count + 1,
      })
    }
  }
  const summaries: ThreadSummary[] = []
  for (const [key, group] of groups) {
    // Handled markers are stored under the raw thread and under its key;
    // either spelling retires the thread from both selections.
    const handled = [...handledThreads].some(
      (marker) => marker === key || threadKeyOf(marker) === key,
    )
    if (!handled) summaries.push({ key, latest: group.latest, count: group.count })
  }
  summaries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  return summaries
}

const subjectOf = (summary: ThreadSummary): string =>
  summary.key === '(no subject)' ? summary.latest.subject.trim() || '(no subject)' : summary.key

const senderOf = (summary: ThreadSummary): string =>
  summary.latest.sender.trim() || 'An unknown sender'

const threadLine = (summary: ThreadSummary, nowMs: number): string =>
  [
    clip(subjectOf(summary), SUBJECT_MAX),
    clip(senderOf(summary), SENDER_MAX),
    `${summary.count} ${summary.count === 1 ? 'message' : 'messages'}`,
    formatAge(summary.latest.dateTs, nowMs),
  ].join(' · ')

/** The card filer the mail watch calls after a poll: one port, no registry knowledge. */
export interface MailCardFiler {
  fileCards(inputs: readonly NewInboxCard[]): void
}

export interface MailFollowThroughInput {
  readonly messages: readonly MailMessage[]
  readonly handledThreads: ReadonlySet<string>
  readonly nowMs: number
  readonly selfAddress: string | null | undefined
}

/**
 * The cards one poll files: at most one digest (threads with a message in
 * the last 24 hours, handled threads excluded) and one follow-up per
 * thread whose latest message is incoming and older than 2 days. The
 * follow-up set stays empty until a self address is configured AND an
 * outbound copy has been observed, so an incoming-only folder can never
 * produce a "you never replied" claim.
 */
export const buildMailCardInputs = (input: MailFollowThroughInput): NewInboxCard[] => {
  const { messages, handledThreads, nowMs, selfAddress } = input
  const summaries = threadSummaries(messages, handledThreads)
  const inputs: NewInboxCard[] = []

  const digestCutoff = nowMs - MAIL_DIGEST_WINDOW_MS
  const active = summaries.filter(
    (summary) => summary.latest.dateTs > 0 && summary.latest.dateTs * 1000 >= digestCutoff,
  )
  if (active.length > 0) {
    const lines = active
      .slice(0, MAIL_DIGEST_MAX_LINES)
      .map((summary) => threadLine(summary, nowMs))
    if (active.length > MAIL_DIGEST_MAX_LINES) {
      lines.push(`and ${active.length - MAIL_DIGEST_MAX_LINES} more threads`)
    }
    inputs.push({
      kind: 'mail_digest',
      origin: 'mail',
      title: clip(
        `Mail digest: ${active.length} ${active.length === 1 ? 'thread' : 'threads'} active in the last 24 hours`,
        TITLE_MAX,
      ),
      body: lines.join('\n'),
      actionLabel: 'Got it',
      windowHours: 24,
      dedupeKey: mailDigestDedupeKey(
        localDayKey(nowMs),
        active.map((summary) => summary.key),
      ),
      meta: { threadCount: active.length },
    })
  }

  const self = normalizeMailSelfAddress(selfAddress)
  if (self !== '' && hasObservedOutbound(messages, selfAddress)) {
    const cutoff = nowMs - MAIL_FOLLOW_UP_AGE_MS
    for (const summary of summaries) {
      const latestMs = summary.latest.dateTs * 1000
      if (summary.latest.dateTs <= 0 || latestMs >= cutoff) continue
      if (senderAddress(summary.latest.sender) === self) continue
      inputs.push({
        kind: 'mail_follow_up',
        origin: 'mail',
        title: clip(`Waiting on you: ${subjectOf(summary)}`, TITLE_MAX),
        body: [
          clip(subjectOf(summary), SUBJECT_MAX),
          `${clip(senderOf(summary), SENDER_MAX)} · ${formatAge(summary.latest.dateTs, nowMs)} · ${summary.count} ${summary.count === 1 ? 'message' : 'messages'}`,
        ].join('\n'),
        actionLabel: 'Handled',
        windowHours: 72,
        dedupeKey: mailFollowUpDedupeKey(summary.key),
        // The thread name stays local to the card (the body carries it too);
        // activity rows only ever see the hash.
        meta: { thread: summary.key, threadHash: sha256Hex(summary.key) },
      })
    }
  }

  return inputs
}
