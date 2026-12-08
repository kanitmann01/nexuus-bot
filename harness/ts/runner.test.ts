// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type CorpusCase, loadCorpus } from './corpus.ts'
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

const setup = (options: {
  readonly goldenValue?: number
  readonly knownDiffs?: string
}): string => {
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

const run = (root: string, today = '2026-01-01') =>
  runHarness({
    corpusDir: join(root, 'corpus'),
    goldenDir: join(root, 'golden'),
    knownDiffsPath: join(root, 'known-diffs.jsonl'),
    registry,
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
    const report = run(workdirRoot())
    expect(report.problems).toEqual([])
    expect(report.counts).toEqual({ pass: 1, accepted: 0, skipped: 1, fail: 0 })
    expect(report.ok).toBe(true)
  })

  it('fails on a mutated golden and names the differing path', () => {
    const report = run(workdirRoot({ goldenValue: 5 }))
    expect(report.ok).toBe(false)
    expect(report.counts.fail).toBe(1)
    const failed = report.cases.find((item) => item.id === 'double-two')
    expect(failed?.diffs).toEqual([{ path: '$.value', expected: '5', actual: '4' }])
    expect(formatReport(report)).toContain('FAIL double-two')
    expect(formatReport(report)).toContain('$.value: expected 5, got 4')
  })

  it('accepts a listed diff and reports it', () => {
    const known = '{"case":"double-two","owner":"@kanit","expires":"2026-03-01"}\n'
    const report = run(workdirRoot({ goldenValue: 5, knownDiffs: known }), '2026-01-01')
    expect(report.ok).toBe(true)
    expect(report.counts).toEqual({ pass: 0, accepted: 1, skipped: 1, fail: 0 })
    expect(formatReport(report)).toContain('ACCEPT double-two (known diff')
  })

  it('fails an expired known diff even when the case is listed', () => {
    const known = '{"case":"double-two","owner":"@kanit","expires":"2025-12-31"}\n'
    const report = run(workdirRoot({ goldenValue: 5, knownDiffs: known }), '2026-01-01')
    expect(report.ok).toBe(false)
    expect(report.counts.fail).toBe(1)
    expect(report.problems.some((problem) => problem.includes('expired on 2025-12-31'))).toBe(true)
  })

  it('fails a diff that is not listed', () => {
    const known = '{"case":"unported","owner":"@kanit","expires":"2026-03-01"}\n'
    const report = run(workdirRoot({ goldenValue: 5, knownDiffs: known }), '2026-01-01')
    expect(report.ok).toBe(false)
    expect(report.counts.fail).toBe(1)
  })

  it('warns about a known diff that no longer differs', () => {
    const known = '{"case":"double-two","owner":"@kanit","expires":"2026-03-01"}\n'
    const report = run(workdirRoot({ knownDiffs: known }))
    expect(report.ok).toBe(true)
    expect(report.warnings).toHaveLength(1)
    expect(report.warnings[0]).toContain('no longer differs')
  })

  it('reports a missing and an orphan golden', () => {
    const root = workdirRoot()
    rmSync(join(root, 'golden/unported.json'))
    write(root, 'golden/orphan.json', golden(1))
    const report = run(root)
    expect(report.ok).toBe(false)
    expect(report.problems).toContain('missing golden: unported.json has no file')
    expect(report.problems).toContain('orphan golden: orphan.json has no corpus case')
  })
})

const workdirRoot = (
  options: { readonly goldenValue?: number; readonly knownDiffs?: string } = {},
) => setup(options)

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
})
