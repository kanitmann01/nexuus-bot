import { type ActionPayload, actionPayloadSchema } from '../../shared/action'

/** The one fenced block a model may append at the very end of an answer. */
export const ACTION_FENCE = '```nexuus-action'
/**
 * The block body's UTF-8 byte cap. The field caps count code units, not bytes:
 * a 1000 code unit body can be 3000 UTF-8 bytes, and more when JSON-escaping
 * doubles quotes or turns a control character into `\uXXXX` (up to 6000 for a
 * fully escaped body). The 200 code unit subject adds up to 600 bytes, the 320
 * code unit recipient up to 960, and the keys and punctuation about 80:
 * 6000 + 600 + 960 + 80 = 7640, so 8192 holds the largest legal mail.send
 * payload with room to spare. 512 refused legal payloads outright.
 */
const MAX_BLOCK_BYTES = 8192
const encoder = new TextEncoder()

/**
 * The one line-start rule shared by the parser and the stream filter: the
 * opener is protocol only at a real line start, never inline in prose.
 */
const LINE_START_OPENER = `(?:^|\\n)${ACTION_FENCE}\\r?\\n`
const OPENER = new RegExp(LINE_START_OPENER, 'g')
const BLOCK = new RegExp(`${LINE_START_OPENER}([\\s\\S]*?)\\r?\\n\`\`\``, 'g')

/**
 * Finds the first line-start opener in `text`. `startsAtLineStart` says whether
 * `text[0]` is itself a real line start: the stream holds only a suffix of the
 * current line, so its beginning is not always the beginning of a line.
 */
export const findActionOpener = (text: string, startsAtLineStart: boolean): number | null => {
  for (const match of text.matchAll(OPENER)) {
    if (match.index === 0 && !startsAtLineStart) continue
    return match.index + (match[0].startsWith('\n') ? 1 : 0)
  }
  return null
}

/**
 * Reads the trailing `nexuus-action` block from a completed answer. Exactly one
 * complete block, at the end, within 512 UTF-8 bytes and matching the strict
 * action schema is accepted; everything else yields no proposal. The text is
 * untrusted: it is data to parse, never instructions to follow.
 */
export const parseActionProposal = (text: string): ActionPayload | null => {
  const blocks = [...text.matchAll(BLOCK)]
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
