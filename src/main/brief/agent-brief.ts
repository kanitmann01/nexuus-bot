import { randomUUID } from 'node:crypto'
import type { Brief, BriefNarrativeCause } from '../../shared/brief'
import type { Commitment } from '../../shared/commitment'
import type { ModelErrorKind } from '../../shared/model'
import { formatMemoryCandidates, withMemoryCandidates } from '../ask/ask-memory'
import type { MemoryGate, MemoryRecord } from '../memory/memory-gate'
import {
  DISABLED_MESSAGE,
  INVALID_ENDPOINT_MESSAGE,
  MISSING_KEY_MESSAGE,
  type ModelClient,
  NO_ENDPOINT_MESSAGE,
  UNREADABLE_CONNECTION_MESSAGE,
  UNREADABLE_KEY_MESSAGE,
} from '../model/model-client'
import { isSampleInboxItemId } from '../sample-desk'
import { type ComposeBriefInput, composeBrief } from './compose-brief'

export type BriefKnowledge = Pick<MemoryRecord, 'id' | 'kind' | 'content'>

export interface GenerateBriefInput extends ComposeBriefInput {
  readonly model: Pick<ModelClient, 'chat'>
  readonly knowledge?: readonly BriefKnowledge[]
  /** Open commitments, so the brief the agent writes can carry them. */
  readonly commitments?: readonly Commitment[]
  /** Why the commitments could not be read; the brief must say so, not "none". */
  readonly commitmentsError?: string
  readonly callId?: string
  readonly brief?: Brief
  /** Recheck the source snapshot immediately before generation. */
  readonly localOnly?: () => boolean
}

const MAX_MANIFEST = 20,
  MAX_NARRATIVE = 2000

/** Why the brief reads memory; the #43 gate records it with the recall. */
export const BRIEF_MEMORY_REASON = 'know what matters in the opening brief'

/**
 * Recall the memory entries the brief is allowed to use.
 *
 * A missing gate or a database failure yields an empty list, so the brief still renders.
 */
export const readBriefKnowledge = (memory: MemoryGate | undefined): readonly BriefKnowledge[] => {
  return withMemoryCandidates(memory, '', BRIEF_MEMORY_REASON).entries
}

/**
 * List the identifiers the brief was built from.
 *
 * The manifest carries ids and statuses only, never stored text.
 */
export const briefManifest = (
  brief: Brief,
  knowledge: readonly BriefKnowledge[],
  commitments: readonly Commitment[] = [],
): string[] => [
  `brief:workbook:${brief.workbook.status}`,
  ...(brief.workbook.status === 'ok'
    ? brief.workbook.highlights.map(
        (highlight) => `brief:workbook:highlight:${highlight.kind}:${highlight.id}`,
      )
    : []),
  ...brief.inbox.items.map((item) => `brief:inbox:item:${item.id}`),
  ...(brief.commitment ? [`brief:commitment:${brief.commitment.meetingUid}`] : []),
  ...knowledge.map((entry) => `brief:memory:${entry.id}`),
  ...commitments
    .filter((commitment) => commitment.status === 'active')
    .slice(0, 20)
    .map((commitment) => `brief:commitment:${commitment.id}`),
]

/** Cache rows predate source provenance: after a workbook switch and clear,
 * an old digest or meeting preview may still describe the sample calendar.
 * Keep those and any previous narrative on Desk only. Derive the request and
 * its manifest from the same allowlist, never the whole renderer snapshot. */
const providerBrief = ({ generatedAt, workbook, inbox }: Brief): Brief => {
  const items = inbox.items.filter((item) => !isSampleInboxItemId(item.id))
  const omitted = inbox.items.length - items.length
  return {
    generatedAt,
    workbook:
      workbook.status === 'missing'
        ? { ...workbook, expectedPath: '' }
        : workbook.status === 'invalid'
          ? { status: 'invalid', expectedPath: '' }
          : workbook,
    inbox: { unreadCount: Math.max(0, inbox.unreadCount - omitted), items },
  }
}

/**
 * Compose the prompt that asks the model to write the brief.
 *
 * The deterministic brief data and the ask path's bounded memory candidates are embedded.
 */
export const briefPrompt = (
  brief: Brief,
  knowledge: readonly BriefKnowledge[],
  commitments: readonly Commitment[] = [],
  commitmentsError?: string,
): string => {
  const active = commitments.filter((commitment) => commitment.status === 'active')
  // The newest matter most, and the count says what was left out instead of
  // silently dropping it. Only the text is sent: an id is not context.
  const newest = active.slice(-20)
  const older = active.length - newest.length
  const commitmentLine = commitmentsError
    ? `Open commitments could not be read (${commitmentsError}). Say that plainly instead of saying none are open.`
    : newest.length === 0
      ? 'No open commitments.'
      : `Open commitments: ${newest.map((commitment) => commitment.text).join('; ')}${older > 0 ? ` (${older} older not shown)` : ''}`
  return formatMemoryCandidates(
    knowledge,
    `You are Nexuus, Kanit Mann's personal agent. Write the opening brief yourself from what you know about him and his data.
Lead with what matters most and say why it matters; skip anything that does not change what he should do. No fixed headings, no filler, at most 120 words.
If the workbook or inbox is degraded, say plainly what failed and what he can do about it.
You may use the known context above, but do not invent facts about him.
If commitments are listed, say what is still open and leave out what is finished.

${commitmentLine}

Deterministic brief data: ${JSON.stringify(providerBrief(brief))}`,
  ).text
}

const failed = (
  message: string,
  manifest: string[],
  call: { readonly id: string; readonly purpose: 'brief' } | null,
  retryable = true,
  cause?: BriefNarrativeCause,
): Brief['narrative'] => ({
  status: 'error',
  message,
  call,
  manifest,
  retryable,
  ...(cause ? { cause } : {}),
})

/** Why no model call was made, or undefined for a message this build does not know. */
const notConfiguredCause = (message: string): BriefNarrativeCause | undefined => {
  if (message === DISABLED_MESSAGE) return 'disabled'
  if (message === UNREADABLE_KEY_MESSAGE || message === UNREADABLE_CONNECTION_MESSAGE)
    return 'unreadable'
  if (message === MISSING_KEY_MESSAGE) return 'no-key'
  if (message === NO_ENDPOINT_MESSAGE) return 'no-endpoint'
  if (message === INVALID_ENDPOINT_MESSAGE) return 'invalid-endpoint'
  // A new message must not be mislabelled: the desk falls back to a neutral line.
  return undefined
}

/** User copy for a provider failure: no raw HTTP status, no transport detail. */
const briefErrorMessage = (kind: ModelErrorKind, message: string): string => {
  if (kind === 'provider-error')
    return 'The AI provider had a problem on its side. Try again shortly.'
  if (kind === 'rate-limited')
    return 'The AI provider is rate limiting requests. Try again shortly.'
  if (kind === 'unauthorized') return 'The AI provider rejected the API key. Check the key.'
  return message
}

const narrative = async (
  input: GenerateBriefInput,
  brief: Brief,
  knowledge: readonly BriefKnowledge[],
  callId: string,
): Promise<Brief['narrative']> => {
  const allEntries = briefManifest(providerBrief(brief), knowledge, input.commitments)
  // Never under-report what was sent: the capped list names how many entries it hides.
  const manifest =
    allEntries.length > MAX_MANIFEST
      ? [...allEntries.slice(0, MAX_MANIFEST), `brief:more:${allEntries.length - MAX_MANIFEST}`]
      : allEntries
  const linkedCall = { id: callId, purpose: 'brief' as const }
  try {
    const outcome = await input.model.chat({
      prompt: briefPrompt(brief, knowledge, input.commitments, input.commitmentsError),
      purpose: 'brief',
      callId,
    })
    if (!outcome.ok) {
      const notConfigured = outcome.error.kind === 'not-configured'
      return failed(
        briefErrorMessage(outcome.error.kind, outcome.error.message),
        manifest,
        notConfigured ? null : linkedCall,
        // Retrying without an endpoint or key cannot help; the calm state says what to do.
        !notConfigured,
        notConfigured ? notConfiguredCause(outcome.error.message) : undefined,
      )
    }
    const text = outcome.data.text.trim()
    return text.length === 0
      ? failed('The agent returned an empty brief. Please try again.', manifest, linkedCall)
      : { status: 'ok', text: text.slice(0, MAX_NARRATIVE), call: linkedCall, manifest }
  } catch {
    return failed('The agent could not write the brief. Please try again.', manifest, linkedCall)
  }
}

/**
 * Compose the brief and let the model write its narrative.
 *
 * Returns the deterministic brief either way; a failed narrative comes back as a retryable error.
 */
export const generateBrief = async (input: GenerateBriefInput): Promise<Brief> => {
  const brief = input.brief ?? composeBrief(input)
  // A sample can coexist with real calendar, inbox and memory entries.
  // A stale narrative request must not transmit either kind of data.
  if (input.sample || brief.sample || input.localOnly?.()) {
    return {
      ...brief,
      narrative: failed(
        'AI summaries are paused because this desk may include sample data.',
        [],
        null,
        false,
        'sample',
      ),
    }
  }
  const knowledge = formatMemoryCandidates(input.knowledge ?? [], '').entries
  return {
    ...brief,
    narrative: await narrative(input, brief, knowledge, input.callId ?? randomUUID()),
  }
}
