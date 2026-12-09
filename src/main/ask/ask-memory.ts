import Database from 'better-sqlite3'
import type { MemoryGate, MemoryRecord } from '../memory/memory-gate'
import { truncateBytes } from './ask-context'

/** Why the ask path reads memory; the gate records it with every request. */
export const ASK_MEMORY_REASON = 'offer candidate memories for this question'
/** Maximum UTF-8 bytes of the whole memory section in one prompt. */
export const MAX_MEMORY_CANDIDATES_BYTES = 2 * 1024
const HEADER =
  'What I remember about Kanit - candidates only; use those relevant to the question and ignore the rest:'
const encoder = new TextEncoder()
const SEPARATOR_BYTES = encoder.encode('\n').length
const HEADER_BYTES = encoder.encode(HEADER).length + SEPARATOR_BYTES

/**
 * Reads memory through the gate (the only reader) and formats candidates for
 * the prompt, header and separators included in the byte bound. No rule selects
 * among them: the model judges relevance. A storage failure leaves the question
 * untouched; an unexpected error stays visible.
 */
export const withMemoryCandidates = (memory: MemoryGate | undefined, question: string): string => {
  if (!memory) return question
  let rows: readonly MemoryRecord[]
  try {
    const recalled = memory.request({ op: 'recall', actor: 'agent', reason: ASK_MEMORY_REASON })
    if (!recalled.ok || !Array.isArray(recalled.data)) return question
    rows = recalled.data
  } catch (error) {
    if (!(error instanceof Database.SqliteError)) throw error
    return question
  }
  const budget = MAX_MEMORY_CANDIDATES_BYTES - HEADER_BYTES
  const lines: string[] = []
  let used = 0
  for (const item of rows) {
    if (budget <= used) break
    const line = truncateBytes(`- (${item.kind}) ${item.content}`, budget)
    const bytes = encoder.encode(line).length + (lines.length > 0 ? SEPARATOR_BYTES : 0)
    if (used + bytes > budget) break
    lines.push(line)
    used += bytes
  }
  return lines.length === 0 ? question : `${HEADER}\n${lines.join('\n')}\n\n${question}`
}
