import { createHash } from 'node:crypto'
import { type CanonicalValue, canonicalJson } from '../../shared/canonical-json'

/** The payload shape the hash binds: the action plus every parameter key. */
export interface HashableActionPayload {
  readonly action: string
  readonly params: { readonly itemId: string; readonly [key: string]: unknown }
}

/**
 * Lowercase hex SHA-256 over the canonical JSON of the exact `{ action, params }`
 * payload. Extra parameter keys are part of the digest, so a widened payload can
 * never match the hash main stored.
 */
export const actionPayloadHash = (payload: HashableActionPayload): string =>
  createHash('sha256')
    .update(canonicalJson(payload as unknown as CanonicalValue), 'utf8')
    .digest('hex')
