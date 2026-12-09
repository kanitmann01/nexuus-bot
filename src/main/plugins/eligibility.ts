import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PluginEligibilityReason } from '../../shared/plugins'

/**
 * Enterprise policy for the plugin marketplace, ported from the Python oracle
 * (`nexuusbot/marketplace/policy.py`).
 *
 * Every decision fails closed: an entry whose risk tier or signature status
 * cannot be read is ineligible, with a reason that names the missing fact,
 * never silently allowed. The policy is a local admin document here; signed
 * policy bundles stay with the marketplace surface.
 */

export const POLICY_FILE = 'policy.json'
export const KILL_SWITCH_FILE = 'kill-switch.json'
export const GOVERNANCE_FILE = 'governance.json'

export const RISK_TIERS = ['T0', 'T1', 'T2', 'T3'] as const
const RISK_RANK: Readonly<Record<string, number>> = Object.fromEntries(
  RISK_TIERS.map((tier, rank) => [tier, rank]),
)
/** Registry v1 indexes label risk low/medium/high; map them onto the tiers. */
const RISK_ALIASES: Readonly<Record<string, string>> = {
  internal: 'T0',
  low: 'T1',
  medium: 'T2',
  high: 'T3',
}

const CATALOG_SOURCES = ['bundled', 'org', 'peer'] as const
const DATA_SOURCES = [
  'excel-watch',
  'json-watch',
  'http-get',
  'calendar-read',
  'mail-digest',
  'outlook-brief',
  'research-brief',
  'csv-watch',
  'markdown-watch',
  'manual-metric',
  'desk-state',
  'compare',
  'aggregate',
] as const
const DEFAULT_SOURCES = [...CATALOG_SOURCES, ...DATA_SOURCES]

export interface PluginPolicy {
  readonly mode: string
  readonly allowedPublishers: readonly string[]
  readonly allowedCategories: readonly string[]
  readonly riskCeiling: string
  readonly networkAllowlist: readonly string[]
  readonly enabledSources: readonly string[]
  readonly killSwitch: readonly string[]
  readonly retentionDays: number
  readonly bodyIngest: boolean
  readonly updateChannel: string
  readonly versionPolicy: string
  readonly platforms: readonly string[]
  readonly minRevocationEpoch: number
  readonly requireSignatures: boolean
  readonly signatureStatus: string
  readonly source: string
}

/** The platform vocabulary the policy speaks, from the running OS. */
export const currentPlatforms = (
  platform: NodeJS.Platform = process.platform,
): readonly string[] => {
  if (platform === 'darwin') return ['macos']
  if (platform === 'win32') return ['windows']
  return [platform]
}

/** The built-in default: curated, T1 ceiling, signatures required. */
export const defaultPolicy = (platforms: readonly string[] = currentPlatforms()): PluginPolicy => ({
  mode: 'curated',
  allowedPublishers: [],
  allowedCategories: [],
  riskCeiling: 'T1',
  networkAllowlist: [],
  enabledSources: [...DEFAULT_SOURCES],
  killSwitch: [],
  retentionDays: 30,
  bodyIngest: false,
  updateChannel: 'manual',
  versionPolicy: 'pinned',
  platforms,
  minRevocationEpoch: 0,
  requireSignatures: true,
  signatureStatus: 'unsigned',
  source: 'built-in',
})

/** Rank a risk tier, or null when the tier is missing or unknown. */
export const riskRank = (tier: unknown): number | null => {
  if (typeof tier !== 'string') return null
  const value = tier.trim()
  if (value in RISK_RANK) return RISK_RANK[value] ?? null
  const alias = RISK_ALIASES[value.toLowerCase()]
  return alias === undefined ? null : (RISK_RANK[alias] ?? null)
}

/** Translate the `fnmatch` subset the host allowlist uses into a RegExp. */
export const fnmatch = (value: string, pattern: string): boolean => {
  let source = '^'
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index] as string
    if (char === '*') source += '.*'
    else if (char === '?') source += '.'
    else if (char === '[') {
      const end = pattern.indexOf(']', index + 1)
      if (end === -1) source += '\\['
      else {
        const body = pattern.slice(index + 1, end).replace(/\\/g, '\\\\')
        source += `[${body.startsWith('!') ? `^${body.slice(1)}` : body}]`
        index = end
      }
    } else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`${source}$`, 'i').test(value)
}

const scopeHost = (value: unknown): string => {
  const text = String(value).trim()
  if (text.includes('://')) {
    try {
      return (new URL(text).hostname ?? '').toLowerCase()
    } catch {
      return ''
    }
  }
  return (text.split('/')[0] ?? '').split(':')[0]?.toLowerCase() ?? ''
}

const hostAllowed = (host: string, patterns: readonly string[]): boolean =>
  patterns.some((pattern) => {
    const text = String(pattern)
    if (text.includes('://')) {
      try {
        return fnmatch(host, (new URL(text).hostname ?? '').toLowerCase())
      } catch {
        return false
      }
    }
    return fnmatch(host, text.toLowerCase())
  })

const reason = (code: string, message: string): PluginEligibilityReason => ({ code, message })

const stringList = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

export type CatalogEntry = Record<string, unknown>

const networkHosts = (entry: CatalogEntry): readonly string[] => {
  const capabilities = entry.capabilities
  if (typeof capabilities === 'object' && capabilities !== null) {
    const network = (capabilities as Record<string, unknown>).network
    if (Array.isArray(network)) return network.map(String).filter((host) => host.trim())
  }
  if (Array.isArray(entry.networkHosts)) {
    return entry.networkHosts.map(String).filter((host) => host.trim())
  }
  const permissions = entry.optionalPermissions
  if (typeof permissions === 'object' && permissions !== null) {
    const network = (permissions as Record<string, unknown>).network
    if (typeof network === 'object' && network !== null) {
      const allow = (network as Record<string, unknown>).allow
      if (Array.isArray(allow)) return allow.map(String).filter((host) => host.trim())
    }
  }
  return []
}

export interface EvaluateOptions {
  readonly installed?: boolean
  readonly networkHosts?: readonly string[]
}

export interface EligibilityDecision {
  readonly eligible: boolean
  readonly reasons: readonly PluginEligibilityReason[]
}

/**
 * Decide whether one catalog entry is eligible under the policy.
 *
 * Every failing rule contributes one reason, so the UI can explain all of them
 * at once. Missing or unreadable facts always produce a reason.
 */
export const evaluate = (
  entry: CatalogEntry,
  policy: PluginPolicy,
  options: EvaluateOptions = {},
): EligibilityDecision => {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    return {
      eligible: false,
      reasons: [reason('policy:source-not-enabled', 'the catalog entry is unreadable')],
    }
  }
  const reasons: PluginEligibilityReason[] = []
  const pluginId = String(entry.id ?? '')
  const source = entry.source
  const publisher = String(entry.publisher ?? '')
  const category = String(entry.category ?? '')

  if (policy.killSwitch.includes(pluginId) || policy.killSwitch.includes('*')) {
    reasons.push(
      reason(
        'policy:kill-switch',
        `${pluginId || 'this plugin'} is disabled by the administrator kill switch`,
      ),
    )
  }

  // Yank and quarantine are governance records written by the admin routes.
  // Both stop installs and updates; deprecation is advisory and stays eligible
  // with its warning carried on the entry.
  if (entry.yanked) {
    reasons.push(
      reason('policy:yanked', `${pluginId || 'this plugin'} was yanked by the administrator`),
    )
  }
  if (entry.quarantined) {
    reasons.push(
      reason('policy:quarantined', `${pluginId || 'this plugin'} is quarantined pending review`),
    )
  }

  if (policy.mode === 'curated' || policy.mode === 'private-only') {
    if (policy.allowedPublishers.length > 0 && !policy.allowedPublishers.includes(publisher)) {
      reasons.push(
        reason(
          'policy:blocked-publisher',
          `publisher ${publisher || '(missing)'} is not on the allowed list`,
        ),
      )
    }
    if (policy.allowedCategories.length > 0 && !policy.allowedCategories.includes(category)) {
      reasons.push(
        reason(
          'policy:blocked-category',
          `category ${category || '(missing)'} is not on the allowed list`,
        ),
      )
    }
  }

  const rank = riskRank(entry.riskTier)
  const ceiling = riskRank(policy.riskCeiling)
  if (rank === null) {
    reasons.push(
      reason('policy:risk-ceiling', 'the entry does not declare a known risk tier (T0-T3)'),
    )
  } else if (ceiling === null || rank > ceiling) {
    reasons.push(
      reason(
        'policy:risk-ceiling',
        `risk tier ${RISK_TIERS[rank]} exceeds the policy ceiling ${policy.riskCeiling || '(missing)'}`,
      ),
    )
  }

  const hosts = options.networkHosts ?? networkHosts(entry)
  for (const value of hosts) {
    const host = scopeHost(value)
    if (!host || !hostAllowed(host, policy.networkAllowlist)) {
      reasons.push(
        reason(
          'policy:network-not-allowed',
          `network host ${host || String(value)} is not on the policy allowlist`,
        ),
      )
    }
  }

  const signature = entry.signature
  const status =
    typeof signature === 'object' && signature !== null
      ? (signature as Record<string, unknown>).status
      : undefined
  // An org publication the administrator approved is the organization's own
  // release: the approval event is its signature of record.
  const signatureOk =
    status === 'signed' || status === 'bundled' || (source === 'org' && status === 'org-approved')
  if (policy.requireSignatures && !signatureOk) {
    reasons.push(
      reason(
        'policy:signature-required',
        `the entry signature is ${String(status ?? 'missing')}; the policy requires a signed release`,
      ),
    )
  }

  let revoked = Boolean(entry.revoked) || Boolean(entry.revokedAt)
  let epoch = 0
  try {
    epoch = Number.parseInt(String(entry.revocationEpoch ?? 0), 10) || 0
  } catch {
    revoked = true
  }
  if (epoch > (policy.minRevocationEpoch || 0)) revoked = true
  if (revoked) {
    reasons.push(
      reason('policy:revoked', "the release is revoked at or after the policy's revocation epoch"),
    )
  }

  if (
    policy.mode === 'private-only' &&
    !options.installed &&
    source !== 'org' &&
    source !== 'bundled'
  ) {
    reasons.push(
      reason(
        'policy:mode-private',
        `private-only mode serves org and bundled plugins, not ${String(source || 'unknown')}`,
      ),
    )
  }

  if (source === undefined || !policy.enabledSources.includes(String(source))) {
    reasons.push(
      reason(
        'policy:source-not-enabled',
        `catalog source ${String(source ?? '(missing)')} is not enabled`,
      ),
    )
  }

  const platforms = entry.platforms
  if (Array.isArray(platforms) && platforms.length > 0) {
    const wanted = new Set(policy.platforms.map((item) => item.toLowerCase()))
    const offered = new Set(platforms.map((item) => String(item).toLowerCase()))
    if (![...offered].some((item) => wanted.has(item))) {
      reasons.push(
        reason(
          'policy:platform',
          `the entry supports ${JSON.stringify([...offered].sort())} but the policy platform is ${JSON.stringify([...wanted].sort())}`,
        ),
      )
    }
  }

  return { eligible: reasons.length === 0, reasons }
}

// -- local overlays --------------------------------------------------------

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

/** The administrator kill-switch overlay, which survives a signed bundle. */
export const loadKillSwitch = (marketplaceDir: string | null): readonly string[] => {
  if (marketplaceDir === null) return []
  const raw = readJson(join(marketplaceDir, KILL_SWITCH_FILE))
  if (Array.isArray(raw))
    return raw.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
  if (typeof raw === 'object' && raw !== null) {
    const plugins = (raw as Record<string, unknown>).plugins
    if (Array.isArray(plugins)) {
      return plugins.filter(
        (item): item is string => typeof item === 'string' && Boolean(item.trim()),
      )
    }
  }
  return []
}

/** Union the kill-switch overlay into a policy without editing the signed document. */
export const applyKillSwitch = (
  policy: PluginPolicy,
  marketplaceDir: string | null,
): PluginPolicy => {
  const overlay = loadKillSwitch(marketplaceDir)
  if (overlay.length === 0) return policy
  return { ...policy, killSwitch: [...new Set([...policy.killSwitch, ...overlay])].sort() }
}

/** Turn the kill switch on or off for one plugin and persist the overlay. */
export const setKillSwitch = (
  marketplaceDir: string,
  pluginId: string,
  enabled: boolean,
): readonly string[] => {
  const id = pluginId.trim()
  if (!id) throw new Error('a plugin id is required')
  const current = new Set(loadKillSwitch(marketplaceDir))
  if (enabled) current.add(id)
  else current.delete(id)
  const plugins = [...current].sort()
  mkdirSync(marketplaceDir, { recursive: true })
  writeFileSync(
    join(marketplaceDir, KILL_SWITCH_FILE),
    `${JSON.stringify({ plugins, updatedAt: new Date().toISOString() }, null, 2)}\n`,
    'utf8',
  )
  return plugins
}

/** The admin governance record; a missing or broken file is empty. */
export const loadGovernance = (marketplaceDir: string | null): Record<string, unknown> => {
  if (marketplaceDir === null) return {}
  const raw = readJson(join(marketplaceDir, GOVERNANCE_FILE))
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}
}

/**
 * Overlay the administrator's governance record onto one catalog entry.
 *
 * A quarantine, yank or deprecation record applies only to the version it
 * names, so another release of the same plugin keeps its status. A quarantine
 * also carries a deprecation block, because the card has one place to explain
 * why a plugin is refused. Returns a copy; the input is not mutated.
 */
export const applyGovernance = (
  entry: CatalogEntry,
  governance: Record<string, unknown>,
): CatalogEntry => {
  const next: CatalogEntry = { ...entry }
  const plugins = governance.plugins
  if (typeof plugins !== 'object' || plugins === null) return next
  const record = (plugins as Record<string, unknown>)[String(entry.id ?? '')]
  if (typeof record !== 'object' || record === null) return next
  const version = entry.version
  for (const action of ['quarantined', 'yanked', 'deprecated'] as const) {
    const item = (record as Record<string, unknown>)[action]
    if (typeof item !== 'object' || item === null) continue
    const fields = item as Record<string, unknown>
    if (fields.version && version && fields.version !== version) continue
    if (action === 'deprecated') {
      next.deprecated = {
        reason: String(fields.reason ?? ''),
        advisory: String(fields.advisory ?? fields.reason ?? ''),
        ...(fields.replacement === undefined ? {} : { replacement: fields.replacement }),
      }
    } else if (action === 'yanked') {
      next.yanked = true
    } else {
      next.quarantined = true
      next.deprecated = {
        reason: String(fields.reason ?? 'quarantined'),
        advisory: `quarantined: ${String(fields.reason ?? '')}`,
        ...(fields.replacement === undefined ? {} : { replacement: fields.replacement }),
      }
    }
  }
  return next
}

/**
 * Load the effective policy from a marketplace directory.
 *
 * The unsigned local admin file is merged onto the defaults, an unknown risk
 * ceiling falls back to T1, and the kill-switch overlay is unioned last. Signed
 * bundles are the marketplace surface's concern, not this loader's.
 */
export const loadEffectivePolicy = (
  marketplaceDir: string | null,
  platforms?: readonly string[],
): { readonly policy: PluginPolicy; readonly warning?: string } => {
  const base = defaultPolicy(platforms ?? currentPlatforms())
  const path = marketplaceDir === null ? null : join(marketplaceDir, POLICY_FILE)
  if (path === null || !existsSync(path)) {
    return { policy: applyKillSwitch(base, marketplaceDir) }
  }
  const raw = readJson(path)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {
      policy: applyKillSwitch(base, marketplaceDir),
      warning: 'policy.json is not an object; the built-in policy stays active',
    }
  }
  const document = raw as Record<string, unknown>
  let riskCeiling = base.riskCeiling
  const warning =
    document.riskCeiling !== undefined && riskRank(document.riskCeiling) === null
      ? `unknown risk ceiling ${JSON.stringify(document.riskCeiling)}; falling back to T1`
      : undefined
  if (document.riskCeiling === undefined) riskCeiling = base.riskCeiling
  else if (warning === undefined) {
    riskCeiling = RISK_TIERS[riskRank(document.riskCeiling) ?? 1] as string
  }
  const list = (key: string, fallback: readonly string[]): readonly string[] =>
    document[key] === undefined ? fallback : stringList(document[key])
  const policy: PluginPolicy = {
    ...base,
    mode: typeof document.mode === 'string' ? document.mode : base.mode,
    allowedPublishers: list('allowedPublishers', base.allowedPublishers),
    allowedCategories: list('allowedCategories', base.allowedCategories),
    riskCeiling,
    networkAllowlist: list('networkAllowlist', base.networkAllowlist),
    enabledSources: list('enabledSources', base.enabledSources),
    killSwitch: list('killSwitch', base.killSwitch),
    retentionDays:
      typeof document.retentionDays === 'number' ? document.retentionDays : base.retentionDays,
    bodyIngest: typeof document.bodyIngest === 'boolean' ? document.bodyIngest : base.bodyIngest,
    updateChannel:
      typeof document.updateChannel === 'string' ? document.updateChannel : base.updateChannel,
    versionPolicy:
      typeof document.versionPolicy === 'string' ? document.versionPolicy : base.versionPolicy,
    platforms: list('platforms', base.platforms),
    minRevocationEpoch:
      typeof document.minRevocationEpoch === 'number'
        ? document.minRevocationEpoch
        : base.minRevocationEpoch,
    requireSignatures:
      typeof document.requireSignatures === 'boolean'
        ? document.requireSignatures
        : base.requireSignatures,
    source: 'local-admin',
  }
  return {
    policy: applyKillSwitch(policy, marketplaceDir),
    ...(warning === undefined ? {} : { warning }),
  }
}
