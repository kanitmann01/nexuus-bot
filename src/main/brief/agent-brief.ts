import { randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import type { Brief } from '../../shared/brief'
import type { MemoryGate, MemoryRecord } from '../memory/memory-gate'
import type { ModelClient } from '../model/model-client'
import { type ComposeBriefInput, composeBrief } from './compose-brief'

export type BriefKnowledge = Pick<MemoryRecord, 'id' | 'kind' | 'content'>

export interface GenerateBriefInput extends ComposeBriefInput {
  readonly model: Pick<ModelClient, 'chat'>
  readonly knowledge?: readonly BriefKnowledge[]
  readonly callId?: string
}

const MAX_KNOWLEDGE = 10,
  MAX_MANIFEST = 20,
  MAX_NARRATIVE = 2000

/** Why the brief reads memory; the #43 gate records it with the recall. */
export const BRIEF_MEMORY_REASON = 'know what matters in the opening brief'

export const readBriefKnowledge = (memory: MemoryGate | undefined): readonly BriefKnowledge[] => {
  if (!memory) return []
  try {
    const recalled = memory.request({ op: 'recall', actor: 'agent', reason: BRIEF_MEMORY_REASON })
    if (!recalled.ok || !Array.isArray(recalled.data)) return []
    const rows = recalled.data
    return rows.slice(0, MAX_KNOWLEDGE).map(({ id, kind, content }) => ({ id, kind, content }))
  } catch (error) {
    if (!(error instanceof Database.SqliteError)) throw error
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
  `You are Nexuus, Kanit Mann's personal agent. Write the opening brief yourself from what you know about him and his data.
Lead with what matters most and say why it matters; skip anything that does not change what he should do. No fixed headings, no filler, at most 120 words. If the workbook or inbox is degraded, say plainly what failed and what he can do about it.
Use the known context below; never invent facts about him.

Deterministic brief data: ${JSON.stringify(brief)}

Known context about Kanit:
${knowledge.length === 0 ? '(nothing stored yet)' : knowledge.map((entry) => `- [${entry.kind}] ${entry.content}`).join('\n')}`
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
  const allEntries = briefManifest(brief, knowledge)
  const manifest = allEntries.slice(0, MAX_MANIFEST)
  if (allEntries.length > MAX_MANIFEST)
    manifest.push(`brief:more:${allEntries.length - MAX_MANIFEST}`)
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
      : { status: 'ok', text: text.slice(0, MAX_NARRATIVE), call: linkedCall, manifest }
  } catch {
    return failed('The agent could not write the brief. Please try again.', manifest, linkedCall)
  }
}

export const generateBrief = async (input: GenerateBriefInput): Promise<Brief> => {
  const brief = composeBrief(input)
  const written = await narrative(input, brief, input.knowledge ?? [], input.callId ?? randomUUID())
  return { ...brief, narrative: written }
}
