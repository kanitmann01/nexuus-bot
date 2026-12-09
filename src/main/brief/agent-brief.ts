import { randomUUID } from 'node:crypto'
import { desc, eq } from 'drizzle-orm'
import type { Brief } from '../../shared/brief'
import type { DatabaseHandle } from '../database/database'
import { memories } from '../database/schema'
import type { ModelClient } from '../model/model-client'
import { type ComposeBriefInput, composeBrief } from './compose-brief'

export interface BriefKnowledge {
  readonly id: string
  readonly kind: string
  readonly content: string
}

export interface GenerateBriefInput extends ComposeBriefInput {
  readonly model: Pick<ModelClient, 'chat'>
  readonly knowledge?: readonly BriefKnowledge[]
  readonly callId?: string
}

const MAX_KNOWLEDGE = 10

export const readBriefKnowledge = (database: DatabaseHandle): readonly BriefKnowledge[] => {
  try {
    return database.orm
      .select({ id: memories.id, kind: memories.kind, content: memories.content })
      .from(memories)
      .where(eq(memories.status, 'active'))
      .orderBy(desc(memories.updatedAt))
      .limit(MAX_KNOWLEDGE)
      .all()
  } catch {
    return []
  }
}

export const briefManifest = (brief: Brief, knowledge: readonly BriefKnowledge[]): string[] => [
  `brief:workbook:${brief.workbook.status}`,
  ...(brief.workbook.status === 'ok'
    ? brief.workbook.highlights.map(
        (highlight) => `brief:workbook:highlight:${highlight.kind}:${highlight.id}`,
      )
    : []),
  ...brief.inbox.items.map((item) => `brief:inbox:item:${item.id}`),
  ...knowledge.map((entry) => `brief:memory:${entry.id}`),
]

export const briefPrompt = (brief: Brief, knowledge: readonly BriefKnowledge[]): string =>
  [
    "You are Nexuus, Kanit Mann's personal agent. Write the opening brief yourself from what you know about him and his data.",
    'Lead with what matters most and say why it matters; skip anything that does not change what he should do. No fixed headings, no filler, at most 120 words.',
    'If the workbook or inbox is degraded, say plainly what failed and what he can do about it.',
    'You may use the known context below, but do not invent facts about him.',
    '',
    `Deterministic brief data: ${JSON.stringify(brief)}`,
    '',
    'Known context about Kanit:',
    ...(knowledge.length === 0
      ? ['(nothing stored yet)']
      : knowledge.map((entry) => `- [${entry.kind}] ${entry.content}`)),
  ].join('\n')

const failed = (
  message: string,
  manifest: string[],
  call: { readonly id: string; readonly purpose: 'brief' } | null,
): Brief['narrative'] => ({
  status: 'error',
  message,
  call,
  manifest,
  retryable: call !== null,
})

const narrative = async (
  input: GenerateBriefInput,
  brief: Brief,
  knowledge: readonly BriefKnowledge[],
  callId: string,
): Promise<Brief['narrative']> => {
  const manifest = briefManifest(brief, knowledge)
  const linkedCall = { id: callId, purpose: 'brief' as const }
  try {
    const outcome = await input.model.chat({
      prompt: briefPrompt(brief, knowledge),
      purpose: 'brief',
      callId,
    })
    if (!outcome.ok) {
      return failed(
        outcome.error.message,
        manifest,
        outcome.error.kind === 'not-configured' ? null : linkedCall,
      )
    }
    const text = outcome.data.text.trim()
    return text.length === 0
      ? failed('The agent returned an empty brief. Please try again.', manifest, linkedCall)
      : { status: 'ok', text, call: linkedCall, manifest }
  } catch {
    return failed('The agent could not write the brief. Please try again.', manifest, linkedCall)
  }
}

export const generateBrief = async (input: GenerateBriefInput): Promise<Brief> => {
  const brief = composeBrief(input)
  const knowledge = input.knowledge ?? []
  const callId = input.callId ?? randomUUID()
  return { ...brief, narrative: await narrative(input, brief, knowledge, callId) }
}
