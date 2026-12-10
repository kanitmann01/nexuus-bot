import { createHash, createPublicKey, verify as cryptoVerify, timingSafeEqual } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compareCodePoints } from '../../shared/canonical-json'

/**
 * The Ed25519 trust chain for the plugin registry, ported from the Python
 * oracle (`nexuusbot/trust`).
 *
 * Every failure is fail-closed and carries a stable code in the
 * `trust:<reason>` vocabulary, because callers switch on the code and never on
 * the prose. Metadata is signed over canonical JSON: sorted keys, compact
 * separators, UTF-8, no floats. The exact bytes matter, so the serializer here
 * is deliberately small and strict rather than a general JSON writer.
 */

export class TrustError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(`${code}: ${message}`)
    this.name = 'TrustError'
    this.code = code
  }
}

type Json = Record<string, unknown>

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const malformed = (what: string, detail = ''): TrustError =>
  new TrustError(
    'trust:bad-signature',
    detail ? `malformed ${what}: ${detail}` : `malformed ${what}`,
  )

// -- canonical bytes -------------------------------------------------------

/**
 * Reject floats and non-string object keys anywhere in a value.
 *
 * Float formatting is the one part of JSON implementations disagree on, so the
 * signed domain is integers and strings only. A boolean is not an integer here,
 * matching the Python check, which tests `isinstance(value, float)` and lets
 * bools through as JSON literals.
 */
const rejectUncanonical = (value: unknown): void => {
  if (typeof value === 'number' && !Number.isInteger(value)) {
    throw new TrustError('trust:bad-signature', 'canonical JSON does not allow floats')
  }
  if (Array.isArray(value)) {
    for (const item of value) rejectUncanonical(item)
    return
  }
  if (isRecord(value)) {
    for (const item of Object.values(value)) rejectUncanonical(item)
  }
}

const canonicalText = (value: unknown): string => {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) {
      throw new TrustError('trust:bad-signature', 'canonical JSON does not allow floats')
    }
    return String(value)
  }
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalText).join(',')}]`
  if (isRecord(value)) {
    const keys = Object.keys(value).sort(compareCodePoints)
    const body = keys.map((key) => `${JSON.stringify(key)}:${canonicalText(value[key])}`).join(',')
    return `{${body}}`
  }
  throw new TrustError('trust:bad-signature', 'value is not canonical JSON')
}

/** Serialise a signed value to the exact UTF-8 bytes the oracle signs. */
export const canonicalBytes = (value: unknown): Buffer => {
  rejectUncanonical(value)
  return Buffer.from(canonicalText(value), 'utf8')
}

// -- base64url -------------------------------------------------------------

const B64U = /^[A-Za-z0-9+/_-]*={0,2}$/

/** Unpadded base64url, the spelling every signed field uses. */

/** Decode base64url, tolerating missing padding and refusing other characters. */
export const b64uDecode = (text: string): Buffer => {
  if (typeof text !== 'string' || !B64U.test(text)) {
    throw new Error('base64url value is not valid')
  }
  const normalised = text.replace(/\+/g, '-').replace(/\//g, '_')
  return Buffer.from(normalised, 'base64url')
}

// -- Ed25519 ---------------------------------------------------------------

// The DER prefix of an Ed25519 SubjectPublicKeyInfo; Node wants a KeyObject,
// and this prefix is what turns 32 raw bytes into one.
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex')

/** Verify one Ed25519 signature over raw bytes with a 32-byte public key. */
const ed25519Verify = (publicKey: Buffer, data: Buffer, signature: Buffer): boolean => {
  if (publicKey.length !== 32 || signature.length !== 64) return false
  try {
    const key = createPublicKey({
      key: Buffer.concat([SPKI_ED25519, publicKey]),
      format: 'der',
      type: 'spki',
    })
    return cryptoVerify(null, data, key, signature)
  } catch {
    return false
  }
}

const sha256Hex = (data: Buffer): string => createHash('sha256').update(data).digest('hex')

// -- document helpers ------------------------------------------------------

const loadDocument = (value: unknown, what: string): Json => {
  if (Buffer.isBuffer(value) || typeof value === 'string') {
    const text = Buffer.isBuffer(value) ? value.toString('utf8') : value
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw malformed(what, 'invalid JSON')
    }
    if (!isRecord(parsed)) throw malformed(what, 'document must be an object')
    return parsed
  }
  if (isRecord(value)) return { ...value }
  throw malformed(what, 'expected JSON bytes')
}

const asMapping = (value: unknown, what: string): Json => {
  if (!isRecord(value)) throw malformed(what, 'expected an object')
  return { ...value }
}

const rejectUnknown = (value: Json, allowed: readonly string[], what: string): void => {
  const unknown = Object.keys(value)
    .filter((key) => !allowed.includes(key))
    .sort(compareCodePoints)
  if (unknown.length > 0) throw malformed(what, `unknown key ${unknown[0]}`)
}

const requireString = (
  value: unknown,
  what: string,
  detail: string,
  { allowEmpty = false } = {},
): string => {
  if (typeof value !== 'string' || (value.length === 0 && !allowEmpty)) {
    throw malformed(what, detail)
  }
  return value
}

const requireInt = (value: unknown, what: string, detail: string, minimum?: number): number => {
  if (typeof value !== 'number' || !Number.isInteger(value)) throw malformed(what, detail)
  if (minimum !== undefined && value < minimum) throw malformed(what, detail)
  return value
}

const parseTime = (value: unknown, what: string, detail: string): number => {
  const text = requireString(value, what, detail)
  const moment = Date.parse(text)
  if (Number.isNaN(moment)) throw malformed(what, detail)
  return moment
}

const nowMs = (now?: number | string | Date): number => {
  if (now === undefined) return Date.now()
  if (now instanceof Date) return now.getTime()
  if (typeof now === 'number') return now
  const moment = Date.parse(now)
  if (Number.isNaN(moment)) throw malformed('now', 'expected ISO 8601')
  return moment
}

const fresh = (expiresAt: string, now: number, what: string): void => {
  if (now > parseTime(expiresAt, what, 'expiresAt')) {
    throw new TrustError('trust:expired', `${what} expired at ${expiresAt}`)
  }
}

const notBefore = (startsAt: string, now: number, what: string): void => {
  if (now < parseTime(startsAt, what, 'notBefore')) {
    throw new TrustError('trust:expired', `${what} is not valid before ${startsAt}`)
  }
}

const b64Field = (value: unknown, length: number, what: string, detail: string): Buffer => {
  const text = requireString(value, what, detail)
  let data: Buffer
  try {
    data = b64uDecode(text)
  } catch {
    throw malformed(what, detail)
  }
  if (data.length !== length) throw malformed(what, detail)
  return data
}

const HEX_64 = /^[0-9a-fA-F]{64}$/

const sha256Field = (value: unknown, what: string, detail: string): string => {
  const text = requireString(value, what, detail)
  if (!HEX_64.test(text)) throw malformed(what, detail)
  return text.toLowerCase()
}

export interface SignatureProof {
  readonly keyId: string
  readonly signature: Buffer
}

const parseSignatures = (value: unknown, what: string): readonly SignatureProof[] => {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length === 0) {
    throw malformed(what, 'signatures must be a non-empty list')
  }
  return value.map((item) => {
    const entry = asMapping(item, `${what} signature`)
    rejectUnknown(entry, ['keyId', 'signature'], `${what} signature`)
    return {
      keyId: requireString(entry.keyId, `${what} signature`, 'keyId'),
      signature: b64Field(entry.signature, 64, `${what} signature`, 'signature'),
    }
  })
}

export interface Envelope {
  readonly keyId: string
  readonly algorithm: string
  readonly signature: string
  readonly digest: string
  readonly signedAt: string
}

const parseEnvelope = (value: unknown, what: string): Envelope => {
  const entry = asMapping(value, `${what} envelope`)
  rejectUnknown(
    entry,
    ['keyId', 'algorithm', 'signature', 'digest', 'signedAt'],
    `${what} envelope`,
  )
  if (entry.algorithm !== 'ed25519') {
    throw malformed(`${what} envelope`, 'algorithm must be ed25519')
  }
  requireString(entry.keyId, `${what} envelope`, 'keyId')
  b64Field(entry.signature, 64, `${what} envelope`, 'signature')
  sha256Field(entry.digest, `${what} envelope`, 'digest')
  parseTime(entry.signedAt, `${what} envelope`, 'signedAt')
  return {
    keyId: entry.keyId as string,
    algorithm: 'ed25519',
    signature: entry.signature as string,
    digest: (entry.digest as string).toLowerCase(),
    signedAt: entry.signedAt as string,
  }
}

/** Verify a detached envelope's digest and signature over one payload. */
export const verifyEnvelope = (payload: unknown, envelope: Envelope, publicKey: Buffer): void => {
  if (envelope.algorithm !== 'ed25519') {
    throw new TrustError('trust:bad-signature', 'unsupported envelope algorithm')
  }
  const data = canonicalBytes(payload)
  const expected = sha256Hex(data)
  const claimed = envelope.digest.toLowerCase()
  const matches =
    claimed.length === expected.length &&
    timingSafeEqual(Buffer.from(claimed, 'utf8'), Buffer.from(expected, 'utf8'))
  if (!matches) {
    throw new TrustError('trust:bad-signature', 'envelope digest does not match payload')
  }
  let signature: Buffer
  try {
    signature = b64uDecode(envelope.signature)
  } catch {
    throw new TrustError('trust:bad-signature', 'envelope signature is not base64url')
  }
  if (!ed25519Verify(publicKey, data, signature)) {
    throw new TrustError('trust:bad-signature', 'envelope signature does not verify')
  }
}

// -- parsed metadata -------------------------------------------------------

export interface TrustKey {
  readonly keyId: string
  readonly publicKey: Buffer
}

export interface RootMetadata {
  readonly threshold: number
  readonly keys: readonly TrustKey[]
  readonly epoch: number
  readonly expiresAt: string
  readonly signatures: readonly SignatureProof[]
  readonly payload: Json
}

export interface PublisherCert {
  readonly publisherId: string
  readonly keyId: string
  readonly publicKey: Buffer
  readonly provenance: { readonly kind: string; readonly value: string }
  readonly notBefore: string
  readonly expiresAt: string
  readonly signatures: readonly SignatureProof[]
  readonly payload: Json
}

export interface ReleaseStatement {
  readonly pluginId: string
  readonly version: string
  readonly digest: string
  readonly category: string
  readonly changelog: string
  readonly minHost: string
  readonly releasedAt: string
  readonly expiresAt: string
  readonly envelope: Envelope | null
  readonly payload: Json
}

export interface RevocationList {
  readonly epoch: number
  readonly issuedAt: string
  readonly expiresAt: string
  readonly publishers: readonly string[]
  readonly keys: readonly string[]
  readonly releases: readonly (readonly [string, string])[]
  readonly signatures: readonly SignatureProof[]
  readonly payload: Json
}

const PROVENANCE_KINDS = ['dns', 'github', 'manual']

/** Parse and shape-check root metadata. No signature is verified here. */
const parseRoot = (value: unknown): RootMetadata => {
  const document = loadDocument(value, 'root')
  rejectUnknown(document, ['payload', 'signatures'], 'root')
  const payload = asMapping(document.payload, 'root payload')
  rejectUnknown(payload, ['threshold', 'keys', 'epoch', 'expiresAt'], 'root payload')
  const threshold = requireInt(payload.threshold, 'root payload', 'threshold', 1)
  if (!Array.isArray(payload.keys) || payload.keys.length === 0) {
    throw malformed('root payload', 'keys must be a non-empty list')
  }
  const seen = new Set<string>()
  const keys = payload.keys.map((item) => {
    const entry = asMapping(item, 'root key')
    rejectUnknown(entry, ['keyId', 'publicKey'], 'root key')
    const keyId = requireString(entry.keyId, 'root key', 'keyId')
    if (seen.has(keyId)) throw malformed('root key', `duplicate keyId ${keyId}`)
    seen.add(keyId)
    return { keyId, publicKey: b64Field(entry.publicKey, 32, 'root key', 'publicKey') }
  })
  if (threshold > keys.length) throw malformed('root payload', 'threshold exceeds the key count')
  const epoch = requireInt(payload.epoch, 'root payload', 'epoch', 1)
  const expiresAt = requireString(payload.expiresAt, 'root payload', 'expiresAt')
  parseTime(expiresAt, 'root payload', 'expiresAt')
  return {
    threshold,
    keys,
    epoch,
    expiresAt,
    signatures: parseSignatures(document.signatures, 'root'),
    payload,
  }
}

/** Parse and shape-check one publisher certificate. */
const parsePublisherCert = (value: unknown): PublisherCert => {
  const document = loadDocument(value, 'publisher certificate')
  rejectUnknown(document, ['payload', 'signatures'], 'publisher certificate')
  const payload = asMapping(document.payload, 'publisher certificate payload')
  rejectUnknown(
    payload,
    ['publisherId', 'keyId', 'publicKey', 'provenance', 'notBefore', 'expiresAt'],
    'publisher certificate payload',
  )
  const provenance = asMapping(payload.provenance, 'publisher certificate provenance')
  rejectUnknown(provenance, ['kind', 'value'], 'publisher certificate provenance')
  const kind = requireString(provenance.kind, 'publisher certificate provenance', 'kind')
  if (!PROVENANCE_KINDS.includes(kind)) {
    throw malformed('publisher certificate provenance', 'unknown provenance kind')
  }
  const value_ = requireString(provenance.value, 'publisher certificate provenance', 'value')
  const notBeforeText = requireString(
    payload.notBefore,
    'publisher certificate payload',
    'notBefore',
  )
  const expiresAt = requireString(payload.expiresAt, 'publisher certificate payload', 'expiresAt')
  parseTime(notBeforeText, 'publisher certificate payload', 'notBefore')
  parseTime(expiresAt, 'publisher certificate payload', 'expiresAt')
  return {
    publisherId: requireString(payload.publisherId, 'publisher certificate payload', 'publisherId'),
    keyId: requireString(payload.keyId, 'publisher certificate payload', 'keyId'),
    publicKey: b64Field(payload.publicKey, 32, 'publisher certificate payload', 'publicKey'),
    provenance: { kind, value: value_ },
    notBefore: notBeforeText,
    expiresAt,
    signatures: parseSignatures(document.signatures, 'publisher certificate'),
    payload,
  }
}

/** Parse a release statement, keeping its envelope as parsed. */
export const parseReleaseStatement = (value: unknown): ReleaseStatement => {
  const document = loadDocument(value, 'release statement')
  rejectUnknown(document, ['payload', 'signature'], 'release statement')
  const payload = asMapping(document.payload, 'release statement payload')
  rejectUnknown(
    payload,
    [
      'pluginId',
      'version',
      'digest',
      'category',
      'changelog',
      'minHost',
      'releasedAt',
      'expiresAt',
    ],
    'release statement payload',
  )
  const releasedAt = requireString(payload.releasedAt, 'release statement payload', 'releasedAt')
  const expiresAt = requireString(payload.expiresAt, 'release statement payload', 'expiresAt')
  parseTime(releasedAt, 'release statement payload', 'releasedAt')
  parseTime(expiresAt, 'release statement payload', 'expiresAt')
  return {
    pluginId: requireString(payload.pluginId, 'release statement payload', 'pluginId'),
    version: requireString(payload.version, 'release statement payload', 'version'),
    digest: sha256Field(payload.digest, 'release statement payload', 'digest'),
    category: requireString(payload.category, 'release statement payload', 'category', {
      allowEmpty: true,
    }),
    changelog: requireString(payload.changelog, 'release statement payload', 'changelog', {
      allowEmpty: true,
    }),
    minHost: requireString(payload.minHost, 'release statement payload', 'minHost', {
      allowEmpty: true,
    }),
    releasedAt,
    expiresAt,
    envelope:
      document.signature === undefined
        ? null
        : parseEnvelope(document.signature, 'release statement'),
    payload,
  }
}

/** Parse a revocation list; an absent limb revokes nothing. */
const parseRevocations = (value: unknown): RevocationList => {
  const document = loadDocument(value, 'revocation list')
  rejectUnknown(document, ['payload', 'signatures'], 'revocation list')
  const payload = asMapping(document.payload, 'revocation list payload')
  rejectUnknown(payload, ['epoch', 'issuedAt', 'expiresAt', 'revoked'], 'revocation list payload')
  const revoked = asMapping(payload.revoked, 'revocation list revoked')
  rejectUnknown(revoked, ['publishers', 'keys', 'releases'], 'revocation list revoked')
  const identifiers = (name: string): readonly string[] => {
    const items = revoked[name] ?? []
    if (!Array.isArray(items)) throw malformed('revocation list revoked', `${name} must be a list`)
    return items.map((item) => requireString(item, 'revocation list revoked', `${name} entry`))
  }
  const rawReleases = revoked.releases ?? []
  if (!Array.isArray(rawReleases)) {
    throw malformed('revocation list revoked', 'releases must be a list')
  }
  const releases = rawReleases.map((item): readonly [string, string] => {
    const entry = asMapping(item, 'revocation release')
    rejectUnknown(entry, ['id', 'version'], 'revocation release')
    return [
      requireString(entry.id, 'revocation release', 'id'),
      requireString(entry.version, 'revocation release', 'version'),
    ] as const
  })
  const issuedAt = requireString(payload.issuedAt, 'revocation list payload', 'issuedAt')
  const expiresAt = requireString(payload.expiresAt, 'revocation list payload', 'expiresAt')
  parseTime(issuedAt, 'revocation list payload', 'issuedAt')
  parseTime(expiresAt, 'revocation list payload', 'expiresAt')
  return {
    epoch: requireInt(payload.epoch, 'revocation list payload', 'epoch', 1),
    issuedAt,
    expiresAt,
    publishers: identifiers('publishers'),
    keys: identifiers('keys'),
    releases,
    signatures: parseSignatures(document.signatures, 'revocation list'),
    payload,
  }
}

const keyFor = (root: RootMetadata, keyId: string): TrustKey | undefined =>
  root.keys.find((key) => key.keyId === keyId)

const thresholdCount = (
  payload: Json,
  signatures: readonly SignatureProof[],
  root: RootMetadata,
  what: string,
): number => {
  const data = canonicalBytes(payload)
  const seen = new Set<string>()
  for (const proof of signatures) {
    const key = keyFor(root, proof.keyId)
    if (key === undefined) {
      throw new TrustError('trust:bad-signature', `${what} signed by unlisted key ${proof.keyId}`)
    }
    if (seen.has(proof.keyId)) continue
    if (ed25519Verify(key.publicKey, data, proof.signature)) seen.add(proof.keyId)
  }
  return seen.size
}

export interface RootAnchor {
  readonly sha256: string
  readonly epoch: number
}

/** Verify root metadata against the pinned anchor and return it. */
export const verifyRoot = (
  rootFileBytes: Buffer | string,
  anchor: RootAnchor | undefined,
  now?: number | string | Date,
): RootMetadata => {
  const raw = Buffer.isBuffer(rootFileBytes) ? rootFileBytes : Buffer.from(rootFileBytes, 'utf8')
  if (anchor === undefined) {
    throw new TrustError('trust:no-anchor', 'no pinned root anchor supplied')
  }
  if (typeof anchor.sha256 !== 'string' || !anchor.sha256) {
    throw new TrustError('trust:no-anchor', 'pinned root anchor has no sha256')
  }
  if (!Number.isInteger(anchor.epoch)) {
    throw new TrustError('trust:no-anchor', 'pinned root anchor has no epoch')
  }
  const actual = sha256Hex(raw)
  const digest = anchor.sha256.toLowerCase()
  const matches =
    actual.length === digest.length &&
    timingSafeEqual(Buffer.from(actual, 'utf8'), Buffer.from(digest, 'utf8'))
  if (!matches) {
    throw new TrustError('trust:bad-signature', 'root metadata does not match the pinned anchor')
  }
  const root = parseRoot(raw)
  const moment = nowMs(now)
  fresh(root.expiresAt, moment, 'root metadata')
  const count = thresholdCount(root.payload, root.signatures, root, 'root metadata')
  if (count < root.threshold) {
    throw new TrustError(
      'trust:bad-signature',
      `root metadata has ${count} valid signatures, needs ${root.threshold}`,
    )
  }
  if (anchor.epoch !== root.epoch) {
    throw new TrustError(
      'trust:stale-epoch',
      `anchor epoch ${anchor.epoch} does not match root epoch ${root.epoch}`,
    )
  }
  return root
}

const isSignatureList = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.every(
    (item) =>
      isRecord(item) &&
      typeof item.keyId === 'string' &&
      (typeof item.signature === 'string' || Buffer.isBuffer(item.signature)),
  )

const isEnvelope = (value: unknown): value is Envelope =>
  isRecord(value) &&
  typeof value.keyId === 'string' &&
  value.algorithm === 'ed25519' &&
  typeof value.signature === 'string' &&
  typeof value.digest === 'string' &&
  typeof value.signedAt === 'string'

const isPublisherCert = (value: unknown): value is PublisherCert =>
  isRecord(value) &&
  typeof value.publisherId === 'string' &&
  typeof value.keyId === 'string' &&
  Buffer.isBuffer(value.publicKey) &&
  isSignatureList(value.signatures) &&
  typeof value.notBefore === 'string' &&
  typeof value.expiresAt === 'string' &&
  isRecord(value.payload)

const isReleaseStatement = (value: unknown): value is ReleaseStatement =>
  isRecord(value) &&
  typeof value.pluginId === 'string' &&
  typeof value.version === 'string' &&
  typeof value.digest === 'string' &&
  typeof value.expiresAt === 'string' &&
  isRecord(value.payload) &&
  (value.envelope === null || isEnvelope(value.envelope))

const isRevocationList = (value: unknown): value is RevocationList =>
  isRecord(value) &&
  typeof value.epoch === 'number' &&
  typeof value.issuedAt === 'string' &&
  typeof value.expiresAt === 'string' &&
  isSignatureList(value.signatures) &&
  isRecord(value.payload) &&
  Array.isArray(value.publishers) &&
  Array.isArray(value.keys) &&
  Array.isArray(value.releases)

/** Verify a publisher certificate's window and root signatures. */
export const verifyPublisherCert = (
  cert: PublisherCert | unknown,
  root: RootMetadata,
  now?: number | string | Date,
): PublisherCert => {
  const document = isPublisherCert(cert) ? cert : parsePublisherCert(cert)
  const moment = nowMs(now)
  fresh(document.expiresAt, moment, 'publisher certificate')
  notBefore(document.notBefore, moment, 'publisher certificate')
  const count = thresholdCount(document.payload, document.signatures, root, 'publisher certificate')
  if (count < root.threshold) {
    throw new TrustError(
      'trust:bad-signature',
      `publisher certificate has ${count} valid signatures, needs ${root.threshold}`,
    )
  }
  return document
}

/** The exact object a detached release pin signs. Renaming a key breaks every pin. */
export const releasePinPayload = (pluginId: string, version: string, digest: string): Json => ({
  pluginId,
  version,
  digest,
})

/** Verify the registry's detached release pin with a certificate key. */
export const verifyReleasePin = (
  pluginId: string,
  version: string,
  digest: string,
  signature: string | null | undefined,
  cert: PublisherCert,
  now?: number | string | Date,
): void => {
  if (!isPublisherCert(cert)) {
    throw new TrustError('trust:bad-signature', 'malformed publisher certificate')
  }
  if (!signature) {
    throw new TrustError('trust:unsigned', `release ${pluginId}@${version} has no signature`)
  }
  fresh(cert.expiresAt, nowMs(now), 'publisher certificate')
  let rawSignature: Buffer
  try {
    rawSignature = b64uDecode(signature)
  } catch {
    throw new TrustError('trust:bad-signature', 'release signature is not base64url')
  }
  const message = canonicalBytes(releasePinPayload(pluginId, version, digest))
  if (!ed25519Verify(cert.publicKey, message, rawSignature)) {
    throw new TrustError(
      'trust:bad-signature',
      `release signature does not verify for ${pluginId}@${version}`,
    )
  }
}

/** Verify a release statement's envelope with a publisher certificate. */
export const verifyRelease = (
  value: ReleaseStatement | unknown,
  cert: PublisherCert,
  now?: number | string | Date,
): ReleaseStatement => {
  if (!isPublisherCert(cert)) {
    throw new TrustError('trust:bad-signature', 'malformed publisher certificate')
  }
  const statement = isReleaseStatement(value) ? value : parseReleaseStatement(value)
  if (statement.envelope === null) {
    throw new TrustError(
      'trust:unsigned',
      `release ${statement.pluginId}@${statement.version} has no signature`,
    )
  }
  if (statement.envelope.keyId !== cert.keyId) {
    throw new TrustError(
      'trust:unknown-publisher',
      `release ${statement.pluginId}@${statement.version} is signed by an unknown key`,
    )
  }
  verifyEnvelope(statement.payload, statement.envelope, cert.publicKey)
  fresh(statement.expiresAt, nowMs(now), 'release statement')
  return statement
}

/** Verify a revocation list's signatures, epoch and freshness. */
export const verifyRevocations = (
  value: RevocationList | unknown,
  root: RootMetadata,
  now?: number | string | Date,
): RevocationList => {
  const revocations = isRevocationList(value) ? value : parseRevocations(value)
  const count = thresholdCount(revocations.payload, revocations.signatures, root, 'revocation list')
  if (count < root.threshold) {
    throw new TrustError(
      'trust:bad-signature',
      `revocation list has ${count} valid signatures, needs ${root.threshold}`,
    )
  }
  if (revocations.epoch !== root.epoch) {
    throw new TrustError(
      'trust:stale-epoch',
      `revocation epoch ${revocations.epoch} does not match root epoch ${root.epoch}`,
    )
  }
  fresh(revocations.expiresAt, nowMs(now), 'revocation list')
  return revocations
}

const isRevoked = (
  revocations: RevocationList,
  publisherId?: string,
  keyId?: string,
  pluginId?: string,
  version?: string,
): boolean => {
  if (publisherId !== undefined && revocations.publishers.includes(publisherId)) return true
  if (keyId !== undefined && revocations.keys.includes(keyId)) return true
  if (pluginId !== undefined && version !== undefined) {
    return revocations.releases.some(([id, at]) => id === pluginId && at === version)
  }
  return false
}

/** Every revoked identifier in one list, for the anti-rollback comparison. */
const revokedIdentifiers = (revocations: RevocationList): ReadonlySet<string> =>
  new Set([
    ...revocations.publishers.map((id) => `publisher:${id}`),
    ...revocations.keys.map((id) => `key:${id}`),
    ...revocations.releases.map(([id, version]) => `release:${id}@${version}`),
  ])

export interface TrustStoreOptions {
  readonly now?: number | string | Date
  readonly anchorPath?: string
}

/**
 * A verified trust directory: anchor + root + publisher certificates +
 * revocations + parsed release statements.
 *
 * Release statements are indexed but not verified on load; each consumer
 * verifies the statement for the release it is about to install, where the
 * publisher, key and release are all known.
 */
export class TrustStore {
  readonly root: RootMetadata
  private revocationsList: RevocationList
  private readonly revocationsPath: string
  private readonly certsByPublisher: ReadonlyMap<string, PublisherCert>
  private readonly releases: ReadonlyMap<string, ReleaseStatement>

  private constructor(
    root: RootMetadata,
    revocations: RevocationList,
    revocationsPath: string,
    certs: ReadonlyMap<string, PublisherCert>,
    releases: ReadonlyMap<string, ReleaseStatement>,
  ) {
    this.root = root
    this.revocationsList = revocations
    this.revocationsPath = revocationsPath
    this.certsByPublisher = certs
    this.releases = releases
  }

  /** The current revocation snapshot; `check` refreshes it from disk first. */
  private get revocations(): RevocationList {
    return this.revocationsList
  }

  static fromDirectory(path: string, options: TrustStoreOptions = {}): TrustStore {
    const now = options.now
    const anchorFile = options.anchorPath ?? join(path, 'anchor.json')
    let anchor: unknown
    try {
      anchor = JSON.parse(readFileSync(anchorFile, 'utf8'))
    } catch {
      throw new TrustError('trust:no-anchor', `no pinned anchor at ${anchorFile}`)
    }
    if (!isRecord(anchor)) {
      throw new TrustError('trust:no-anchor', 'pinned root anchor is unreadable')
    }
    let rootBytes: Buffer
    try {
      rootBytes = readFileSync(join(path, 'root.json'))
    } catch {
      throw new TrustError('trust:no-anchor', 'root metadata is missing')
    }
    const root = verifyRoot(rootBytes, anchor as unknown as RootAnchor, now)

    const certs = new Map<string, PublisherCert>()
    const byKey = new Set<string>()
    const publishersDir = join(path, 'publishers')
    let files: string[] = []
    try {
      files = readdirSync(publishersDir)
        .filter((name) => name.endsWith('.json'))
        .sort()
    } catch {
      files = []
    }
    for (const name of files) {
      const cert = verifyPublisherCert(readFileSync(join(publishersDir, name)), root, now)
      if (certs.has(cert.publisherId)) {
        throw malformed('publisher certificate', `duplicate publisher ${cert.publisherId}`)
      }
      if (byKey.has(cert.keyId)) {
        throw malformed('publisher certificate', `duplicate keyId ${cert.keyId}`)
      }
      certs.set(cert.publisherId, cert)
      byKey.add(cert.keyId)
    }

    // A missing revocations file becomes an empty list that expires with the
    // root, so the store never runs without a revocation TTL. A present but
    // broken file is a TrustError and is not swallowed.
    let revocationBytes: Buffer | null = null
    try {
      revocationBytes = readFileSync(join(path, 'revocations.json'))
    } catch {
      revocationBytes = null
    }
    const revocations: RevocationList =
      revocationBytes === null
        ? {
            epoch: root.epoch,
            issuedAt: '',
            expiresAt: root.expiresAt,
            publishers: [],
            keys: [],
            releases: [],
            signatures: [],
            payload: {},
          }
        : verifyRevocations(revocationBytes, root, now)

    const releases = new Map<string, ReleaseStatement>()
    const releasesDir = join(path, 'releases')
    let releaseFiles: string[] = []
    try {
      for (const pluginDir of readdirSync(releasesDir).sort()) {
        let names: string[]
        try {
          names = readdirSync(join(releasesDir, pluginDir)).sort()
        } catch {
          continue
        }
        for (const name of names) {
          if (name.endsWith('.json')) releaseFiles.push(join(releasesDir, pluginDir, name))
        }
      }
    } catch {
      releaseFiles = []
    }
    for (const file of releaseFiles) {
      const statement = parseReleaseStatement(readFileSync(file))
      const key = `${statement.pluginId}@${statement.version}`
      if (releases.has(key)) {
        throw malformed('release statement', `duplicate release ${key}`)
      }
      releases.set(key, statement)
    }

    return new TrustStore(root, revocations, join(path, 'revocations.json'), certs, releases)
  }

  /**
   * Re-check root freshness, revocations, every certificate and publisher
   * revocation.
   *
   * Unlike the oracle's per-install store, this one lives for the whole app
   * session, so the revocation snapshot is re-read and re-verified from disk
   * first: a release revoked after startup is refused on the next use. A
   * deleted file keeps the last good snapshot; a broken one fails closed.
   */
  check(now?: number | string | Date): void {
    const moment = nowMs(now)
    this.refreshRevocations(moment)
    fresh(this.root.expiresAt, moment, 'root metadata')
    this.checkRevocations(moment)
    this.assertWithinRevocationTtl(this.root.expiresAt, 'root metadata', moment)
    for (const cert of this.certsByPublisher.values()) {
      verifyPublisherCert(cert, this.root, moment)
      this.assertWithinRevocationTtl(cert.expiresAt, 'publisher certificate', moment)
      if (isRevoked(this.revocations, cert.publisherId, cert.keyId)) {
        throw new TrustError('trust:revoked', `publisher ${cert.publisherId} or its key is revoked`)
      }
    }
  }

  private refreshRevocations(now: number): void {
    let bytes: Buffer
    try {
      bytes = readFileSync(this.revocationsPath)
    } catch {
      // A deleted or unreadable file keeps the last verified snapshot.
      return
    }
    const next = verifyRevocations(bytes, this.root, now)
    // Anti-rollback: a validly signed but older list must not un-revoke a
    // release. An equal timestamp may only add revocations; a newer one may
    // correct them, because the administrator signed it after this snapshot.
    const previous = revokedIdentifiers(this.revocationsList)
    const nextIds = revokedIdentifiers(next)
    const dropped = [...previous].filter((id) => !nextIds.has(id))
    const previousIssuedAt = this.revocationsList.issuedAt
      ? parseTime(this.revocationsList.issuedAt, 'revocation list', 'issuedAt')
      : 0
    const nextIssuedAt = parseTime(next.issuedAt, 'revocation list', 'issuedAt')
    if (
      nextIssuedAt < previousIssuedAt ||
      (nextIssuedAt === previousIssuedAt && dropped.length > 0)
    ) {
      throw new TrustError(
        'trust:stale-epoch',
        `the revocation list on disk is not newer than the one in use${dropped[0] === undefined ? '' : ` (it no longer revokes ${dropped[0]})`}`,
      )
    }
    this.revocationsList = next
  }

  private checkRevocations(now: number): void {
    if (this.revocations.epoch !== this.root.epoch) {
      throw new TrustError(
        'trust:stale-epoch',
        `revocation epoch ${this.revocations.epoch} is stale for root epoch ${this.root.epoch}`,
      )
    }
    if (this.revocations.expiresAt) fresh(this.revocations.expiresAt, now, 'revocation list')
  }

  private assertWithinRevocationTtl(expiresAt: string, what: string, now: number): void {
    this.checkRevocations(now)
    if (!this.revocations.expiresAt) return
    if (
      parseTime(expiresAt, what, 'expiresAt') >
      parseTime(this.revocations.expiresAt, 'revocation list', 'expiresAt')
    ) {
      throw new TrustError(
        'trust:stale-epoch',
        `${what} expires after the revocation list; refresh revocations`,
      )
    }
  }

  /** Resolve a publisher certificate and prove it still authorises its key. */
  certFor(publisherId: string, keyId?: string, now?: number | string | Date): PublisherCert {
    const cert = this.certsByPublisher.get(publisherId)
    if (cert === undefined) {
      throw new TrustError('trust:unknown-publisher', `no publisher certificate for ${publisherId}`)
    }
    if (keyId !== undefined && keyId !== cert.keyId) {
      throw new TrustError(
        'trust:unknown-publisher',
        `publisher ${publisherId} has no key ${keyId}`,
      )
    }
    verifyPublisherCert(cert, this.root, now)
    this.assertWithinRevocationTtl(cert.expiresAt, 'publisher certificate', nowMs(now))
    this.assertNotRevoked(publisherId, cert.keyId, undefined, undefined, now)
    return cert
  }

  /** Fail with trust:revoked when any supplied identifier is revoked. */
  assertNotRevoked(
    publisherId?: string,
    keyId?: string,
    pluginId?: string,
    version?: string,
    now?: number | string | Date,
  ): void {
    if (
      publisherId === undefined &&
      keyId === undefined &&
      pluginId === undefined &&
      version === undefined
    ) {
      return
    }
    this.checkRevocations(nowMs(now))
    if (isRevoked(this.revocations, publisherId, keyId, pluginId, version)) {
      const detail =
        pluginId !== undefined && version !== undefined
          ? `${pluginId}@${version}`
          : (pluginId ?? publisherId ?? keyId ?? 'release')
      throw new TrustError('trust:revoked', `${detail} is revoked`)
    }
  }

  /** Verify the indexed statement for one release, end to end. */
  verifyRelease(
    pluginId: string,
    version: string,
    cert?: PublisherCert,
    now?: number | string | Date,
  ): ReleaseStatement {
    if (cert === undefined) {
      throw new TrustError(
        'trust:unknown-publisher',
        `no publisher certificate supplied for ${pluginId}@${version}`,
      )
    }
    const trusted = this.certFor(cert.publisherId, cert.keyId, now)
    const statement = this.releases.get(`${pluginId}@${version}`)
    if (statement === undefined) {
      throw new TrustError(
        'trust:unsigned',
        `no signed release statement for ${pluginId}@${version}`,
      )
    }
    verifyRelease(statement, trusted, now)
    this.assertWithinRevocationTtl(statement.expiresAt, 'release statement', nowMs(now))
    if (statement.pluginId !== pluginId || statement.version !== version) {
      throw new TrustError(
        'trust:bad-signature',
        `release statement does not describe ${pluginId}@${version}`,
      )
    }
    this.assertNotRevoked(trusted.publisherId, trusted.keyId, pluginId, version, now)
    return statement
  }

  /** Verify the registry's detached pin for one release, and that it stands. */
  verifyPin(
    pluginId: string,
    version: string,
    digest: string,
    signature: string | null | undefined,
    cert: PublisherCert,
    now?: number | string | Date,
  ): void {
    const trusted = this.certFor(cert.publisherId, cert.keyId, now)
    verifyReleasePin(pluginId, version, digest, signature, trusted, now)
    this.assertNotRevoked(trusted.publisherId, trusted.keyId, pluginId, version, now)
  }
}

/** The slice of a trust store the registry and runner need, so both are testable with a fake. */
export interface TrustVerifier {
  /** Re-check the store is still current at this instant; throws TrustError. */
  check(now?: number | string | Date): void
  certFor(publisherId: string, keyId?: string, now?: number | string | Date): PublisherCert
  verifyRelease(
    pluginId: string,
    version: string,
    cert?: PublisherCert,
    now?: number | string | Date,
  ): ReleaseStatement
  verifyPin(
    pluginId: string,
    version: string,
    digest: string,
    signature: string | null | undefined,
    cert: PublisherCert,
    now?: number | string | Date,
  ): void
}

/**
 * The verifier to use when a trust directory exists but could not be loaded.
 *
 * Dropping the store instead would make a broken trust chain look like "no
 * trust configured", and a policy with `requireSignatures: false` would then
 * accept an unsigned plugin. Every method throws the typed reason, so a broken
 * store refuses every run whatever the policy says.
 */
export const unavailableTrust = (cause: unknown): TrustVerifier => {
  const error =
    cause instanceof TrustError
      ? cause
      : new TrustError(
          'trust:store-unavailable',
          cause instanceof Error ? cause.message : 'the trust store could not be loaded',
        )
  const fail = (): never => {
    throw error
  }
  return { check: fail, certFor: fail, verifyRelease: fail, verifyPin: fail }
}
