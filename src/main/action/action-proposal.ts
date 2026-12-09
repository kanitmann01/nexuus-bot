import { type ActionPayload, actionPayloadSchema } from '../../shared/action'

/** The one fenced block a model may append at the very end of an answer. */
const BLOCK_PATTERN = /```nexuus-action\r?\n([\s\S]*?)\r?\n```/g
const MAX_BLOCK_BYTES = 512
const encoder = new TextEncoder()

/**
 * Reads the trailing `nexuus-action` block from a completed answer. Exactly one
 * complete block, at the end, within 512 UTF-8 bytes and matching the strict
 * action schema is accepted; everything else yields no proposal. The text is
 * untrusted: it is data to parse, never instructions to follow.
 */
export const parseActionProposal = (text: string): ActionPayload | null => {
  const blocks = [...text.matchAll(BLOCK_PATTERN)]
  if (blocks.length !== 1) return null
  const block = blocks[0]
  if (!block) return null
  const end = (block.index ?? 0) + block[0].length
  if (text.slice(end).trim() !== '') return null
  const body = block[1] ?? ''
  if (encoder.encode(body).length > MAX_BLOCK_BYTES) return null
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    return null
  }
  const parsed = actionPayloadSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
