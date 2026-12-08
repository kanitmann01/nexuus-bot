import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  CanonicalJsonError,
  type CanonicalValue,
  canonicalJson,
} from '../../src/shared/canonical-json.ts'
import { type CorpusCase, DEFAULT_CLOCK, HarnessError, loadCorpus } from './corpus.ts'
import { type CanonicalDiff, diffCanonical } from './diff.ts'
import { fingerprint, type KnownDiff, parseKnownDiffs, utcDate } from './known-diffs.ts'

/**
 * The target registry is the seam between the corpus and the TypeScript port.
 *
 * A target is wired here once its implementation exists. A corpus case whose
 * target is absent is reported as skipped, never as a pass: the harness says
 * out loud which semantics are not ported yet.
 */
export interface TargetContext {
  /** Fixed epoch seconds for store timestamps. */
  readonly clock: number
  /** "Now" for time-aware reads, defaulting to the clock. */
  readonly now: number
}

export type TargetRunner = (input: unknown, context: TargetContext) => unknown
export type TargetRegistry = Readonly<Record<string, TargetRunner>>

export const targets: TargetRegistry = {
  canonicalize: (input) => input as CanonicalValue,
}

export type CaseOutcome =
  | { readonly kind: 'ok'; readonly caseId: string; readonly value: CanonicalValue }
  | { readonly kind: 'error'; readonly caseId: string; readonly error: string }
  | { readonly kind: 'skipped'; readonly caseId: string; readonly reason: string }

const errorCode = (error: unknown): string => {
  if (error instanceof CanonicalJsonError) {
    return error.code
  }
  if (error instanceof Error && error.name.length > 0) {
    return error.name
  }
  return 'unknown-error'
}

/** Execute one case, turning a thrown value into the same stable outcome the goldens use. */
export const runCase = (
  corpusCase: CorpusCase,
  registry: TargetRegistry = targets,
): CaseOutcome => {
  const runner = registry[corpusCase.target]
  if (runner === undefined) {
    return {
      kind: 'skipped',
      caseId: corpusCase.id,
      reason: `target "${corpusCase.target}" is not ported to TypeScript`,
    }
  }

  const clock = corpusCase.clock ?? DEFAULT_CLOCK
  const now = corpusCase.now ?? clock
  try {
    const value = runner(corpusCase.input, { clock, now })
    // A value the serializer rejects (NaN, a cycle, ...) is the case's result too.
    canonicalJson(value as CanonicalValue)
    return { kind: 'ok', caseId: corpusCase.id, value: value as CanonicalValue }
  } catch (error) {
    return { kind: 'error', caseId: corpusCase.id, error: errorCode(error) }
  }
}

/** The canonical golden text for an outcome, including the file's final newline. */
export const outcomeText = (outcome: CaseOutcome): string => {
  if (outcome.kind === 'ok') {
    return `${canonicalJson({ case: outcome.caseId, status: 'ok', value: outcome.value })}\n`
  }
  if (outcome.kind === 'error') {
    return `${canonicalJson({ case: outcome.caseId, status: 'error', error: outcome.error })}\n`
  }
  throw new HarnessError(`a skipped case has no golden text: ${outcome.caseId}`)
}

export type CaseStatus = 'pass' | 'accepted' | 'skipped' | 'fail'

export interface CaseReport {
  readonly id: string
  readonly status: CaseStatus
  readonly detail: string | undefined
  readonly diffs: readonly CanonicalDiff[]
  /** SHA-256 of the canonical actual text, printed so a known diff can be filed. */
  readonly fingerprint: string | undefined
}

export interface HarnessCounts {
  readonly pass: number
  readonly accepted: number
  readonly skipped: number
  readonly fail: number
}

export interface HarnessReport {
  readonly cases: readonly CaseReport[]
  readonly problems: readonly string[]
  readonly warnings: readonly string[]
  readonly counts: HarnessCounts
  readonly ok: boolean
}

export interface HarnessOptions {
  readonly corpusDir: string
  readonly goldenDir: string
  readonly knownDiffsPath: string
  readonly registry?: TargetRegistry
  /** YYYY-MM-DD, injectable so expiry is testable. */
  readonly today?: string
}

const count = (cases: readonly CaseReport[]): HarnessCounts => ({
  pass: cases.filter((item) => item.status === 'pass').length,
  accepted: cases.filter((item) => item.status === 'accepted').length,
  skipped: cases.filter((item) => item.status === 'skipped').length,
  fail: cases.filter((item) => item.status === 'fail').length,
})

const knownDiffDetail = (entry: KnownDiff): string =>
  `known diff, owner ${entry.owner}, expires ${entry.expires}: ${entry.reason}`

/**
 * Run the whole corpus and compare every outcome with its committed golden.
 * A difference is accepted only when `known-diffs.jsonl` lists the case and
 * the entry has not expired.
 */
export const runHarness = (options: HarnessOptions): HarnessReport => {
  const registry = options.registry ?? targets
  const today = options.today ?? utcDate()
  const corpusCases = loadCorpus(options.corpusDir)
  const known = parseKnownDiffs(readFileSync(options.knownDiffsPath, 'utf8'), today)
  const problems: string[] = [...known.problems]
  const warnings: string[] = []

  const caseIds = new Set(corpusCases.map((item) => item.id))
  for (const entry of known.entries.values()) {
    if (!caseIds.has(entry.case)) {
      problems.push(`known-diffs: "${entry.case}" has no corpus case`)
    }
  }

  const goldenFiles = readdirSync(options.goldenDir)
    .filter((name) => name.endsWith('.json'))
    .sort()
  const goldenIds = new Set(goldenFiles.map((name) => name.slice(0, -'.json'.length)))
  for (const caseId of caseIds) {
    if (!goldenIds.has(caseId)) {
      problems.push(`missing golden: ${caseId}.json has no file`)
    }
  }
  for (const goldenId of goldenIds) {
    if (!caseIds.has(goldenId)) {
      problems.push(`orphan golden: ${goldenId}.json has no corpus case`)
    }
  }

  const usedKnownDiffs = new Set<string>()
  const seenDiffIds = new Set<string>()
  const reports: CaseReport[] = []

  for (const corpusCase of corpusCases) {
    const outcome = runCase(corpusCase, registry)
    if (outcome.kind === 'skipped') {
      reports.push({
        id: corpusCase.id,
        status: 'skipped',
        detail: outcome.reason,
        diffs: [],
        fingerprint: undefined,
      })
      continue
    }

    const actual = outcomeText(outcome)
    const goldenPath = join(options.goldenDir, `${corpusCase.id}.json`)
    const expected = existsSync(goldenPath) ? readFileSync(goldenPath, 'utf8') : ''
    if (expected === actual) {
      reports.push({
        id: corpusCase.id,
        status: 'pass',
        detail: undefined,
        diffs: [],
        fingerprint: undefined,
      })
      continue
    }

    seenDiffIds.add(corpusCase.id)
    const actualFingerprint = fingerprint(actual)
    const knownEntry = known.entries.get(corpusCase.id)
    if (knownEntry !== undefined && knownEntry.fingerprint === actualFingerprint) {
      usedKnownDiffs.add(corpusCase.id)
      reports.push({
        id: corpusCase.id,
        status: 'accepted',
        detail: knownDiffDetail(knownEntry),
        diffs: expected === '' ? [] : diffCanonical(expected, actual),
        fingerprint: actualFingerprint,
      })
      continue
    }

    if (knownEntry !== undefined) {
      warnings.push(
        `known-diffs: "${corpusCase.id}" entry does not match the actual outcome; update or remove it (owner ${knownEntry.owner}, expires ${knownEntry.expires})`,
      )
    }
    reports.push({
      id: corpusCase.id,
      status: 'fail',
      detail: expected === '' ? 'no golden file' : undefined,
      diffs: expected === '' ? [] : diffCanonical(expected, actual),
      fingerprint: actualFingerprint,
    })
  }

  const skippedIds = new Set(
    reports.filter((item) => item.status === 'skipped').map((item) => item.id),
  )
  for (const entry of known.entries.values()) {
    if (usedKnownDiffs.has(entry.case)) {
      continue
    }
    const suffix = `(owner ${entry.owner}, expires ${entry.expires})`
    if (skippedIds.has(entry.case)) {
      warnings.push(`known-diffs: "${entry.case}" entry unused: the case is skipped ${suffix}`)
    } else if (!seenDiffIds.has(entry.case)) {
      warnings.push(`known-diffs: "${entry.case}" no longer differs; remove the entry ${suffix}`)
    }
  }

  const counts = count(reports)
  return {
    cases: reports,
    problems,
    warnings,
    counts,
    ok: problems.length === 0 && counts.fail === 0,
  }
}

/** Human-readable report: only non-passing cases, then the summary. */
export const formatReport = (report: HarnessReport): string => {
  const lines: string[] = []
  for (const item of report.cases) {
    if (item.status === 'fail') {
      lines.push(`FAIL ${item.id}`)
      if (item.detail !== undefined) {
        lines.push(`  ${item.detail}`)
      }
      for (const diff of item.diffs) {
        lines.push(`  ${diff.path}: expected ${diff.expected}, got ${diff.actual}`)
      }
      if (item.fingerprint !== undefined) {
        lines.push(`  fingerprint: ${item.fingerprint}`)
      }
    } else if (item.status === 'accepted') {
      lines.push(`ACCEPT ${item.id} (${item.detail ?? 'known diff'})`)
      for (const diff of item.diffs) {
        lines.push(`  ${diff.path}: expected ${diff.expected}, got ${diff.actual}`)
      }
    } else if (item.status === 'skipped') {
      lines.push(`SKIP ${item.id} (${item.detail ?? 'not ported'})`)
    }
  }
  for (const problem of report.problems) {
    lines.push(`ERROR ${problem}`)
  }
  for (const warning of report.warnings) {
    lines.push(`WARN ${warning}`)
  }
  const { pass, accepted, skipped, fail } = report.counts
  lines.push(
    `harness: ${report.cases.length} cases, ${pass} pass, ${accepted} accepted, ${skipped} skipped, ${fail} fail`,
  )
  return lines.join('\n')
}
