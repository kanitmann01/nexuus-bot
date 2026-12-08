// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { fingerprint, parseKnownDiffs } from './known-diffs.ts'

const digest = 'a'.repeat(64)

const entry = (caseId: string, expires: string, extra = ''): string =>
  `{"case":"${caseId}","owner":"@kanit","expires":"${expires}","reason":"port pending","fingerprint":"${digest}"${extra}}`

describe('parseKnownDiffs', () => {
  it('accepts an entry through its expiry date', () => {
    const result = parseKnownDiffs(`${entry('case-a', '2026-03-01')}\n`, '2026-03-01')
    expect(result.problems).toEqual([])
    expect(result.entries.get('case-a')).toEqual({
      case: 'case-a',
      owner: '@kanit',
      expires: '2026-03-01',
      reason: 'port pending',
      fingerprint: digest,
    })
  })

  it('reports an entry as expired the day after', () => {
    const result = parseKnownDiffs(entry('case-a', '2026-03-01'), '2026-03-02')
    expect(result.entries.size).toBe(0)
    expect(result.problems).toHaveLength(1)
    expect(result.problems[0]).toContain('expired on 2026-03-01')
  })

  it('rejects malformed lines, duplicates and impossible dates', () => {
    const text = [
      'not json',
      entry('case-a', '2026-02-30'),
      entry('case-b', '2026-03-01'),
      entry('case-b', '2026-04-01'),
      '{"case":"case-c","expires":"2026-03-01"}',
    ].join('\n')
    const result = parseKnownDiffs(text, '2026-01-01')
    expect(result.entries.size).toBe(1)
    expect(result.problems).toHaveLength(4)
    expect(result.problems.some((problem) => problem.includes('duplicate'))).toBe(true)
  })

  it('requires a reason and a SHA-256 fingerprint', () => {
    const noReason = `{"case":"case-a","owner":"@kanit","expires":"2026-03-01","fingerprint":"${digest}"}`
    const badFingerprint =
      '{"case":"case-b","owner":"@kanit","expires":"2026-03-01","reason":"x","fingerprint":"nope"}'
    const result = parseKnownDiffs(`${noReason}\n${badFingerprint}`, '2026-01-01')
    expect(result.entries.size).toBe(0)
    expect(result.problems.some((problem) => problem.includes('reason is required'))).toBe(true)
    expect(result.problems.some((problem) => problem.includes('fingerprint must be'))).toBe(true)
  })
})

describe('fingerprint', () => {
  it('is a stable SHA-256 of the canonical text', () => {
    expect(fingerprint('{\n  "value": 4\n}\n')).toMatch(/^[0-9a-f]{64}$/)
    expect(fingerprint('a')).not.toBe(fingerprint('b'))
  })
})
