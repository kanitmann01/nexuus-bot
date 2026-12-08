import { createHash } from 'node:crypto'

/**
 * `known-diffs.jsonl`: divergences the team has consciously accepted.
 *
 * One JSON object per line, keyed by case id:
 *
 *   {"case":"inbox-add-basic","owner":"@kanit","expires":"2026-03-01","reason":"port pending","fingerprint":"<sha256>"}
 *
 * `owner` says who must resolve it, `expires` (YYYY-MM-DD) is the last day it is
 * accepted, and `reason` is mandatory. `fingerprint` is the SHA-256 of the
 * canonical actual outcome text: the entry accepts exactly that divergence, not
 * a blank cheque for any later diff on the same case. The runner prints the
 * fingerprint of every failing case so an accepted one can be filed by copying
 * it. An expired entry, a malformed line, a duplicate case or an entry for no
 * corpus case is an error. A diff that is not listed is an error too, so the
 * file can only ever shrink on purpose.
 */

const CASE_ID = /^[a-z0-9][a-z0-9-]*$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const FINGERPRINT = /^[0-9a-f]{64}$/

export interface KnownDiff {
  readonly case: string
  readonly owner: string
  readonly expires: string
  readonly reason: string
  readonly fingerprint: string
}

export interface KnownDiffs {
  readonly entries: ReadonlyMap<string, KnownDiff>
  /** Everything that makes the file unusable, already worded for the report. */
  readonly problems: readonly string[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isRealDate = (text: string): boolean => {
  if (!DATE.test(text)) {
    return false
  }
  const parsed = new Date(`${text}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text
}

/** Whether `text` is a real calendar date in the harness's YYYY-MM-DD form. */
export const isUtcDate = isRealDate

/**
 * The fingerprint of one accepted divergence: SHA-256 of the canonical actual
 * outcome text (with its final newline, exactly what the runner compares).
 */
export const fingerprint = (canonicalText: string): string =>
  createHash('sha256').update(canonicalText, 'utf8').digest('hex')

/** Today as YYYY-MM-DD in UTC, the same calendar the goldens use. */
export const utcDate = (now: Date = new Date()): string => now.toISOString().slice(0, 10)

/**
 * Parse and validate the file. `today` is injectable so expiry is testable;
 * an entry is accepted through its expiry date and expired the day after.
 */
export const parseKnownDiffs = (text: string, today: string): KnownDiffs => {
  const entries = new Map<string, KnownDiff>()
  const problems: string[] = []

  text.split(/\r?\n/).forEach((line, index) => {
    if (line.trim().length === 0) {
      return
    }
    const location = `known-diffs.jsonl:${index + 1}`
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch (error) {
      problems.push(`${location}: invalid JSON: ${(error as Error).message}`)
      return
    }
    if (!isRecord(raw)) {
      problems.push(`${location}: an entry must be a JSON object`)
      return
    }
    const caseId = raw.case
    const owner = raw.owner
    const expires = raw.expires
    const reason = raw.reason
    const fingerprintText = raw.fingerprint
    if (typeof caseId !== 'string' || !CASE_ID.test(caseId)) {
      problems.push(`${location}: case must match ${CASE_ID.source}`)
      return
    }
    if (typeof owner !== 'string' || owner.trim().length === 0) {
      problems.push(`${location}: owner is required`)
      return
    }
    if (typeof expires !== 'string' || !isRealDate(expires)) {
      problems.push(`${location}: expires must be a real YYYY-MM-DD date`)
      return
    }
    if (typeof reason !== 'string' || reason.trim().length === 0) {
      problems.push(`${location}: reason is required`)
      return
    }
    if (typeof fingerprintText !== 'string' || !FINGERPRINT.test(fingerprintText)) {
      problems.push(`${location}: fingerprint must be a lowercase SHA-256 hex digest`)
      return
    }
    if (entries.has(caseId)) {
      problems.push(`${location}: duplicate entry for "${caseId}"`)
      return
    }
    if (expires < today) {
      problems.push(`${location}: entry for "${caseId}" expired on ${expires}`)
      return
    }
    entries.set(caseId, { case: caseId, owner, expires, reason, fingerprint: fingerprintText })
  })

  return { entries, problems }
}
