import type { MemoryGate, MemoryRecord } from '../memory/memory-gate'
import { truncateBytes } from './ask-context'

/** Why the ask path reads memory; the gate records it with every request. */
export const ASK_MEMORY_REASON = 'offer candidate memories for this question'
/** Total UTF-8 bytes of memory candidates in one prompt. */
export const MAX_MEMORY_CANDIDATES_BYTES = 2 * 1024
const HEADER =
  'What I remember about Kanit - candidates only; use those relevant to the question and ignore the rest:'
const encoder = new TextEncoder()

/**
 * Reads memory through the gate (the only reader) and formats candidates for
 * the prompt. No rule selects among them: the model judges relevance. A read
 * failure leaves the question untouched rather than failing the answer.
 */
export const withMemoryCandidates = (memory: MemoryGate | undefined, question: string): string => {
  if (!memory) return question
  let rows: readonly MemoryRecord[]
  try {
    const recalled = memory.request({ op: 'recall', actor: 'agent', reason: ASK_MEMORY_REASON })
    if (!recalled.ok || !Array.isArray(recalled.data)) return question
    rows = recalled.data
  } catch {
    return question
  }
  const lines: string[] = []
  let used = 0
  for (const item of rows) {
    const line = truncateBytes(`- (${item.kind}) ${item.content}`, MAX_MEMORY_CANDIDATES_BYTES)
    const bytes = encoder.encode(line).length
    if (used + bytes > MAX_MEMORY_CANDIDATES_BYTES) break
    lines.push(line)
    used += bytes
  }
  return lines.length === 0 ? question : `${HEADER}\n${lines.join('\n')}\n\n${question}`
}
