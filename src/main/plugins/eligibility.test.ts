import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyGovernance,
  applyKillSwitch,
  type CatalogEntry,
  currentPlatforms,
  defaultPolicy,
  evaluate,
  fnmatch,
  loadEffectivePolicy,
  loadKillSwitch,
  riskRank,
} from './eligibility'

const tempDirs: string[] = []
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-policy-'))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const platform = currentPlatforms('win32')

const entry = (overrides: CatalogEntry = {}): CatalogEntry => ({
  id: 'sample-plugin',
  version: '1.0.0',
  source: 'bundled',
  publisher: 'acme',
  category: 'demo',
  riskTier: 'T1',
  signature: { status: 'signed' },
  platforms: ['windows'],
  ...overrides,
})

const codes = (result: { reasons: readonly { code: string }[] }): Set<string> =>
  new Set(result.reasons.map((item) => item.code))

describe('riskRank', () => {
  it('ranks the four tiers and maps the legacy aliases', () => {
    expect([riskRank('T0'), riskRank('T1'), riskRank('T2'), riskRank('T3')]).toEqual([0, 1, 2, 3])
    expect(riskRank('low')).toBe(1)
    expect(riskRank('MEDIUM')).toBe(2)
    expect(riskRank('nonsense')).toBeNull()
    expect(riskRank(undefined)).toBeNull()
  })
})

describe('evaluate', () => {
  it('allows an ordinary signed bundled plugin under the default policy', () => {
    expect(evaluate(entry(), defaultPolicy(platform))).toEqual({ eligible: true, reasons: [] })
  })

  it('blocks the kill switch, including the wildcard', () => {
    const killed = evaluate(entry(), { ...defaultPolicy(platform), killSwitch: ['sample-plugin'] })
    expect(killed.eligible).toBe(false)
    expect(codes(killed)).toEqual(new Set(['policy:kill-switch']))
    expect(evaluate(entry(), { ...defaultPolicy(platform), killSwitch: ['*'] }).eligible).toBe(
      false,
    )
  })

  it('blocks a publisher or category outside the allowlists', () => {
    const policy = {
      ...defaultPolicy(platform),
      allowedPublishers: ['other'],
      allowedCategories: ['finance'],
    }
    expect(codes(evaluate(entry(), policy))).toEqual(
      new Set(['policy:blocked-publisher', 'policy:blocked-category']),
    )
  })

  it('blocks a risk tier above the ceiling and a missing or unknown tier', () => {
    expect(codes(evaluate(entry({ riskTier: 'T3' }), defaultPolicy(platform)))).toEqual(
      new Set(['policy:risk-ceiling']),
    )
    expect(codes(evaluate(entry({ riskTier: undefined }), defaultPolicy(platform)))).toEqual(
      new Set(['policy:risk-ceiling']),
    )
    expect(codes(evaluate(entry({ riskTier: 'T9' }), defaultPolicy(platform)))).toEqual(
      new Set(['policy:risk-ceiling']),
    )
  })

  it('checks network hosts against the allowlist', () => {
    const networked = entry({ networkHosts: ['https://api.example.com/v1'] })
    expect(codes(evaluate(networked, defaultPolicy(platform)))).toEqual(
      new Set(['policy:network-not-allowed']),
    )
    const allowed = { ...defaultPolicy(platform), networkAllowlist: ['api.example.com'] }
    expect(evaluate(networked, allowed).eligible).toBe(true)
    const wildcard = { ...defaultPolicy(platform), networkAllowlist: ['*.example.com'] }
    expect(evaluate(networked, wildcard).eligible).toBe(true)
  })

  it('requires a signature unless the policy switches it off', () => {
    const unsigned = entry({ signature: { status: 'unsigned' } })
    expect(codes(evaluate(unsigned, defaultPolicy(platform)))).toEqual(
      new Set(['policy:signature-required']),
    )
    expect(
      evaluate(unsigned, { ...defaultPolicy(platform), requireSignatures: false }).eligible,
    ).toBe(true)
  })

  it('blocks a revoked release or one at a newer epoch', () => {
    expect(codes(evaluate(entry({ revoked: true }), defaultPolicy(platform)))).toEqual(
      new Set(['policy:revoked']),
    )
    const policy = { ...defaultPolicy(platform), minRevocationEpoch: 2 }
    expect(codes(evaluate(entry({ revocationEpoch: 3 }), policy))).toEqual(
      new Set(['policy:revoked']),
    )
    // "at or after": the minimum epoch itself is revoked, one below is not.
    expect(codes(evaluate(entry({ revocationEpoch: 2 }), policy))).toEqual(
      new Set(['policy:revoked']),
    )
    expect(codes(evaluate(entry({ revocationEpoch: 1 }), policy))).toEqual(new Set())
    expect(codes(evaluate(entry({ revocationEpoch: 0 }), policy))).toEqual(new Set())
    for (const bad of ['not-a-number', '2x', -1, 2.5]) {
      expect(codes(evaluate(entry({ revocationEpoch: bad }), defaultPolicy(platform)))).toContain(
        'policy:revoked',
      )
    }
  })

  it('never lets a prototype key or an unknown mode pass the gates', () => {
    expect(codes(evaluate(entry({ riskTier: 'constructor' }), defaultPolicy(platform)))).toEqual(
      new Set(['policy:risk-ceiling']),
    )
    expect(codes(evaluate(entry(), { ...defaultPolicy(platform), mode: 'yolo' }))).toEqual(
      new Set(['policy:mode-unknown']),
    )
  })

  it('serves only org and bundled plugins in private-only mode', () => {
    const policy = { ...defaultPolicy(platform), mode: 'private-only' }
    expect(codes(evaluate(entry({ source: 'peer' }), policy))).toEqual(
      new Set(['policy:mode-private']),
    )
    expect(evaluate(entry({ source: 'peer' }), policy, { installed: true }).eligible).toBe(true)
    for (const source of ['org', 'bundled']) {
      expect(evaluate(entry({ source }), policy).eligible).toBe(true)
    }
  })

  it('refuses a disabled or missing source', () => {
    const policy = { ...defaultPolicy(platform), enabledSources: ['bundled'] }
    expect(codes(evaluate(entry({ source: 'peer' }), policy))).toEqual(
      new Set(['policy:source-not-enabled']),
    )
    expect(codes(evaluate(entry({ source: undefined }), policy))).toEqual(
      new Set(['policy:source-not-enabled']),
    )
  })

  it('checks the platform intersection', () => {
    expect(evaluate(entry({ platforms: ['macos'] }), defaultPolicy(platform)).eligible).toBe(false)
    expect(
      evaluate(entry({ platforms: ['macos', 'windows'] }), defaultPolicy(platform)).eligible,
    ).toBe(true)
  })

  it('reports every failing rule together', () => {
    const result = evaluate(
      entry({
        riskTier: 'T3',
        signature: { status: 'unsigned' },
        source: 'peer',
        networkHosts: ['evil.example'],
        revoked: true,
      }),
      { ...defaultPolicy(platform), allowedPublishers: ['other'], enabledSources: ['bundled'] },
    )
    expect(result.eligible).toBe(false)
    expect(codes(result)).toEqual(
      new Set([
        'policy:blocked-publisher',
        'policy:risk-ceiling',
        'policy:network-not-allowed',
        'policy:signature-required',
        'policy:revoked',
        'policy:source-not-enabled',
      ]),
    )
  })

  it('skips the publisher and category lists in open mode', () => {
    const policy = {
      ...defaultPolicy(platform),
      mode: 'open',
      allowedPublishers: ['other'],
      allowedCategories: ['finance'],
    }
    expect(evaluate(entry(), policy).eligible).toBe(true)
  })

  it('never silently allows missing fields or an unreadable entry', () => {
    const sparse = evaluate({ id: 'x' }, defaultPolicy(platform))
    expect(sparse.eligible).toBe(false)
    expect(codes(sparse)).toEqual(
      new Set(['policy:risk-ceiling', 'policy:signature-required', 'policy:source-not-enabled']),
    )
    expect(evaluate(null as unknown as CatalogEntry, defaultPolicy(platform)).eligible).toBe(false)
  })

  it('marks yanked and quarantined entries ineligible but only warns on deprecation', () => {
    expect(codes(evaluate(entry({ yanked: true }), defaultPolicy(platform)))).toEqual(
      new Set(['policy:yanked']),
    )
    expect(codes(evaluate(entry({ quarantined: true }), defaultPolicy(platform)))).toEqual(
      new Set(['policy:quarantined']),
    )
    expect(
      evaluate(entry({ deprecated: { reason: 'old' } }), defaultPolicy(platform)).eligible,
    ).toBe(true)
  })
})

describe('fnmatch', () => {
  it('supports the glob subset used by the host allowlist', () => {
    expect(fnmatch('api.example.com', '*.example.com')).toBe(true)
    expect(fnmatch('api.example.com', 'api.?xample.com')).toBe(true)
    expect(fnmatch('api.example.com', 'example.com')).toBe(false)
  })
})

describe('local overlays', () => {
  it('loads and unions the kill-switch overlay', () => {
    const dir = tempDir()
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'kill-switch.json'), JSON.stringify({ plugins: ['bad-plugin'] }))
    expect(loadKillSwitch(dir)).toEqual(['bad-plugin'])
    expect(applyKillSwitch(defaultPolicy(platform), dir).killSwitch).toEqual(['bad-plugin'])
    expect(loadKillSwitch(null)).toEqual([])
  })

  it('applies governance records only to the version they name', () => {
    const governance = {
      plugins: {
        demo: {
          yanked: { version: '1.0.0', reason: 'broken' },
          quarantined: { version: '2.0.0', reason: 'unsafe' },
          deprecated: { reason: 'old', replacement: 'demo-2' },
        },
      },
    }
    expect(applyGovernance({ id: 'demo', version: '1.0.0' }, governance).yanked).toBe(true)
    expect(
      applyGovernance({ id: 'demo', version: '1.0.0' }, governance).quarantined,
    ).toBeUndefined()
    const quarantined = applyGovernance({ id: 'demo', version: '2.0.0' }, governance)
    expect(quarantined.quarantined).toBe(true)
    expect((quarantined.deprecated as { advisory: string }).advisory).toBe('old')
    expect(applyGovernance({ id: 'demo', version: '3.0.0' }, governance).yanked).toBeUndefined()
  })

  it('merges a local admin policy, falling back on a bad ceiling', () => {
    const dir = tempDir()
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'policy.json'),
      JSON.stringify({ mode: 'private-only', riskCeiling: 'T2', killSwitch: ['bad-plugin'] }),
    )
    const loaded = loadEffectivePolicy(dir, platform)
    expect(loaded.policy.mode).toBe('private-only')
    expect(loaded.policy.riskCeiling).toBe('T2')
    expect(loaded.policy.killSwitch).toEqual(['bad-plugin'])

    writeFileSync(join(dir, 'policy.json'), JSON.stringify({ riskCeiling: 'T9' }))
    const fallback = loadEffectivePolicy(dir, platform)
    expect(fallback.policy.riskCeiling).toBe('T1')
    expect(fallback.warning).toContain('unknown risk ceiling')

    writeFileSync(join(dir, 'policy.json'), '{broken')
    expect(loadEffectivePolicy(dir, platform).warning).toBeDefined()
    expect(loadEffectivePolicy(null, platform).warning).toBeUndefined()
  })
})
