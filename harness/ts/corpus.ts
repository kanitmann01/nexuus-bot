import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The corpus side of the differential harness, shared with the Python runner.
 *
 * Each `corpus/*.jsonl` line is one case. The value tags (`$type`) carry what
 * plain JSON cannot: big integers, exact floats, dates and `undefined`.
 */

/** A fixed clock keeps store timestamps reproducible (2025-01-01T00:00:00Z). */
export const DEFAULT_CLOCK = 1_735_689_600

const CASE_ID = /^[a-z0-9][a-z0-9-]*$/

/** One corpus case, already validated. */
export interface CorpusCase {
  readonly id: string
  readonly target: string
  readonly input: unknown
  readonly clock: number | undefined
  readonly now: number | undefined
}

/** A corpus or golden problem the runner reports instead of crashing. */
export class HarnessError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HarnessError'
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const actual = Object.keys(value)
  return actual.length === keys.length && keys.every((key) => key in value)
}

const parseFloatTag = (text: string): number => {
  switch (text.trim().toLowerCase()) {
    case 'inf':
    case '+inf':
    case 'infinity':
    case '+infinity':
      return Number.POSITIVE_INFINITY
    case '-inf':
    case '-infinity':
      return Number.NEGATIVE_INFINITY
    default:
      return Number(text)
  }
}

/**
 * Turn a corpus JSON value into the runtime value it stands for.
 *
 * A tagged object is recognized only when it has exactly the documented keys,
 * so a real object can never be mistaken for one.
 */
export const decodeValue = (raw: unknown): unknown => {
  if (Array.isArray(raw)) {
    return raw.map(decodeValue)
  }
  if (!isRecord(raw)) {
    return raw
  }

  const tag = raw.$type
  if (tag === 'undefined' && hasExactKeys(raw, ['$type'])) {
    return undefined
  }
  if (tag === 'int' && hasExactKeys(raw, ['$type', 'value'])) {
    return BigInt(String(raw.value))
  }
  if (tag === 'float' && hasExactKeys(raw, ['$type', 'value'])) {
    return parseFloatTag(String(raw.value))
  }
  if (tag === 'date' && hasExactKeys(raw, ['$type', 'value'])) {
    return new Date(String(raw.value))
  }

  const decoded: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    decoded[key] = decodeValue(value)
  }
  return decoded
}

const toCase = (raw: Record<string, unknown>, location: string): CorpusCase => {
  const id = raw.id
  const target = raw.target
  if (typeof id !== 'string' || !CASE_ID.test(id)) {
    throw new HarnessError(`${location}: id must match ${CASE_ID.source}`)
  }
  if (typeof target !== 'string' || target.length === 0) {
    throw new HarnessError(`${location}: target is required`)
  }
  const clock = raw.clock
  const now = raw.now
  let input: unknown
  try {
    input = decodeValue(raw.input)
  } catch (error) {
    throw new HarnessError(`${location}: invalid input: ${(error as Error).message}`)
  }
  return {
    id,
    target,
    input,
    clock: typeof clock === 'number' ? clock : undefined,
    now: typeof now === 'number' ? now : undefined,
  }
}

/** Read every `*.jsonl` case, sorted by file and line, with unique ids. */
export const loadCorpus = (folder: string): CorpusCase[] => {
  const cases: CorpusCase[] = []
  const seen = new Set<string>()

  const files = readdirSync(folder)
    .filter((name) => name.endsWith('.jsonl'))
    .sort()
  for (const name of files) {
    const path = join(folder, name)
    const lines = readFileSync(path, 'utf8').split(/\r?\n/)
    lines.forEach((line, index) => {
      if (line.trim().length === 0) {
        return
      }
      const location = `${path}:${index + 1}`
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch (error) {
        throw new HarnessError(`${location}: invalid JSON: ${(error as Error).message}`)
      }
      if (!isRecord(parsed)) {
        throw new HarnessError(`${location}: a case must be a JSON object`)
      }
      const parsedCase = toCase(parsed, location)
      if (seen.has(parsedCase.id)) {
        throw new HarnessError(`${location}: duplicate case id "${parsedCase.id}"`)
      }
      seen.add(parsedCase.id)
      cases.push(parsedCase)
    })
  }

  if (cases.length === 0) {
    throw new HarnessError(`no corpus cases under ${folder}`)
  }
  return cases
}
