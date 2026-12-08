// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type CorpusCase, loadCorpus } from './corpus.ts'
import { fingerprint } from './known-diffs.ts'
import { formatReport, runCase, runHarness, type TargetRegistry } from './runner.ts'

const directories: string[] = []

const workdir = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-harness-'))
  directories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const write = (root: string, path: string, text: string): void => {
  const target = join(root, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, text, 'utf8')
}

const registry: TargetRegistry = {
  double: (input) => Number(input) * 2,
}

const golden = (value: number): string =>
  ['{', '  "case": "double-two",', '  "status": "ok",', `  "value": ${value}`, '}', ''].join('\n')

/** The fingerprint of the outcome the fixture actually produces for `value`. */
const digestOf = (value: number): string => fingerprint(golden(value))

const knownEntry = (caseId: string, value: number, expires = '2026-03-01'): string =>
  `{"case":"${caseId}","owner":"@kanit","expires":"${expires}","reason":"port pending","fingerprint":"${digestOf(value)}"}\n`

interface SetupOptions {
  readonly goldenValue?: number
  readonly knownDiffs?: string
}

const setup = (options: SetupOptions = {}): string => {
  const root = workdir()
  write(
    root,
    'corpus/cases.jsonl',
    [
      '{"id":"double-two","target":"double","input":2}',
      '{"id":"unported","target":"not-ported","input":1}',
      '',
    ].join('\n'),
  )
  write(root, 'golden/double-two.json', golden(options.goldenValue ?? 4))
  write(root, 'golden/unported.json', golden(1))
  write(root, 'known-diffs.jsonl', options.knownDiffs ?? '')
  return root
}

const run = (root: string, today = '2026-01-01', customRegistry: TargetRegistry = registry) =>
  runHarness({
    corpusDir: join(root, 'corpus'),
    goldenDir: join(root, 'golden'),
    knownDiffsPath: join(root, 'known-diffs.jsonl'),
    registry: customRegistry,
    today,
  })

const corpusCase = (overrides: Partial<CorpusCase> = {}): CorpusCase => ({
  id: 'case',
  target: 'canonicalize',
  input: null,
  clock: undefined,
  now: undefined,
  ...overrides,
})

describe('runCase', () => {
  it('dispatches to the registered target with a decoded value', () => {
    const outcome = runCase(corpusCase({ input: 9007199254740993n }))
    expect(outcome).toEqual({ kind: 'ok', caseId: 'case', value: 9007199254740993n })
  })

  it('reports a target with no TS implementation as skipped, never as passed', () => {
    expect(runCase(corpusCase({ target: 'settings.get' }))).toEqual({
      kind: 'skipped',
      caseId: 'case',
      reason: 'target "settings.get" is not ported to TypeScript',
    })
  })

  it('turns a serializer rejection into a stable error outcome', () => {
    expect(runCase(corpusCase({ input: Number.NaN }))).toEqual({
      kind: 'error',
      caseId: 'case',
      error: 'non-finite-number',
    })
    expect(runCase(corpusCase({ input: Number.POSITIVE_INFINITY }))).toEqual({
      kind: 'error',
      caseId: 'case',
      error: 'non-finite-number',
    })
  })

  it('passes the fixed clock and now to the target', () => {
    const seen: string[] = []
    const outcome = runCase(corpusCase({ target: 'probe', clock: 10, now: 20 }), {
      probe: (_input, context) => {
        seen.push(`${context.clock}/${context.now}`)
        return null
      },
    })
    expect(outcome.kind).toBe('ok')
    expect(seen).toEqual(['10/20'])
  })
})

describe('runHarness', () => {
  it('passes matching goldens and skips unported targets', () => {
    const report = run(setup())
    expect(report.problems).toEqual([])
    expect(report.counts).toEqual({ pass: 1, accepted: 0, skipped: 1, fail: 0 })
    expect(report.ok).toBe(true)
  })

  it('fails on a mutated golden and names the differing path', () => {
    const report = run(setup({ goldenValue: 5 }))
    expect(report.ok).toBe(false)
    expect(report.counts.fail).toBe(1)
    const failed = report.cases.find((item) => item.id === 'double-two')
    expect(failed?.diffs).toEqual([{ path: '$.value', expected: '5', actual: '4' }])
    expect(failed?.fingerprint).toBe(digestOf(4))
    expect(formatReport(report)).toContain('FAIL double-two')
    expect(formatReport(report)).toContain('$.value: expected 5, got 4')
    expect(formatReport(report)).toContain(`fingerprint: ${digestOf(4)}`)
  })

  it('accepts a listed diff, reports its paths, and keeps it visible', () => {
    const report = run(setup({ goldenValue: 5, knownDiffs: knownEntry('double-two', 4) }))
    expect(report.ok).toBe(true)
    expect(report.counts).toEqual({ pass: 0, accepted: 1, skipped: 1, fail: 0 })
    const reportText = formatReport(report)
    expect(reportText).toContain('ACCEPT double-two (known diff')
    expect(reportText).toContain('$.value: expected 5, got 4')
  })

  it('fails when an accepted case diverges again with a different outcome', () => {
    const root = setup({ goldenValue: 5, knownDiffs: knownEntry('double-two', 4) })
    const accepted = run(root)
    expect(accepted.counts.accepted).toBe(1)
    expect(accepted.ok).toBe(true)

    const changed = run(root, '2026-01-01', { double: () => 6 })
    expect(changed.ok).toBe(false)
    expect(changed.counts.fail).toBe(1)
    expect(changed.warnings.some((warning) => warning.includes('does not match'))).toBe(true)
  })

  it('fails an expired known diff even when the case is listed', () => {
    const known = knownEntry('double-two', 4, '2025-12-31')
    const report = run(setup({ goldenValue: 5, knownDiffs: known }), '2026-01-01')
    expect(report.ok).toBe(false)
    expect(report.counts.fail).toBe(1)
    expect(report.problems.some((problem) => problem.includes('expired on 2025-12-31'))).toBe(true)
  })

  it('fails a diff that is not listed', () => {
    const known = knownEntry('unported', 1)
    const report = run(setup({ goldenValue: 5, knownDiffs: known }), '2026-01-01')
    expect(report.ok).toBe(false)
    expect(report.counts.fail).toBe(1)
  })

  it('warns about a known diff that no longer differs', () => {
    const report = run(setup({ knownDiffs: knownEntry('double-two', 4) }))
    expect(report.ok).toBe(true)
    expect(report.warnings).toHaveLength(1)
    expect(report.warnings[0]).toContain('no longer differs')
  })

  it('warns that an entry for a skipped case is unused', () => {
    const report = run(setup({ knownDiffs: knownEntry('unported', 1) }))
    expect(report.ok).toBe(true)
    expect(report.warnings).toHaveLength(1)
    expect(report.warnings[0]).toContain('entry unused: the case is skipped')
  })

  it('reports a missing and an orphan golden', () => {
    const root = setup()
    rmSync(join(root, 'golden/unported.json'))
    write(root, 'golden/orphan.json', golden(1))
    const report = run(root)
    expect(report.ok).toBe(false)
    expect(report.problems).toContain('missing golden: unported.json has no file')
    expect(report.problems).toContain('orphan golden: orphan.json has no corpus case')
  })
})

// loadCorpus is exercised through runHarness; this keeps its contract explicit.
describe('loadCorpus', () => {
  it('decodes tags and rejects duplicate ids', () => {
    const root = workdir()
    write(
      root,
      'corpus/a.jsonl',
      '{"id":"tagged","target":"canonicalize","input":{"$type":"date","value":"2026-01-02T03:04:05.678Z"}}',
    )
    const cases = loadCorpus(join(root, 'corpus'))
    expect(cases[0]?.input).toEqual(new Date('2026-01-02T03:04:05.678Z'))

    write(root, 'corpus/b.jsonl', '{"id":"tagged","target":"canonicalize","input":1}')
    expect(() => loadCorpus(join(root, 'corpus'))).toThrow(/duplicate case id/)
  })

  it('wraps a malformed value tag in a HarnessError with its location', () => {
    const root = workdir()
    write(
      root,
      'corpus/a.jsonl',
      '{"id":"bad-tag","target":"canonicalize","input":{"$type":"int","value":"not-a-number"}}',
    )
    expect(() => loadCorpus(join(root, 'corpus'))).toThrow(/a\.jsonl:1: invalid input:/)
  })
})
