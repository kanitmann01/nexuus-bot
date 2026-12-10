// @vitest-environment node
// RED tests for #41 "Approval card for proposed actions" - shared proposal/approval schemas.
// Contract source: issue #41's newest (settled pre-build review) comment, then spec-41-interfaces.md.
// It overrides the spec where they disagree: proposals are session-only (no receipt migration),
// approve/dismiss carry the proposal id AND the payload hash, and the error enum is append-only.
//
// ASSUMED (the interface spec pins behaviour, not module names):
//   ./action                       actionPayloadSchema, proposalSchema, approveActionRequestSchema,
//                                  dismissActionRequestSchema, approveActionDataSchema,
//                                  dismissActionDataSchema (all strict objects).
//   ../main/action/action-payload  actionPayloadHash({ action, params }) -> lowercase hex SHA-256
//                                  of canonicalJson({ action, params }).
// Modules load through a variable path, so a missing module fails each test, not collection.
import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { canonicalJson } from './canonical-json'
import { ipcErrorCodeSchema } from './ipc-contract'

type Schema = { safeParse(value: unknown): { success: boolean } }
type ActionModule = {
  actionPayloadSchema: Schema
  proposalSchema: Schema
  approveActionRequestSchema: Schema
  dismissActionRequestSchema: Schema
  approveActionDataSchema: Schema
  dismissActionDataSchema: Schema
}
type HashModule = {
  actionPayloadHash(payload: { action: string; params: { itemId: string } }): string
}

const actionPath = './action'
const hashPath = '../main/action/action-payload'
let action: ActionModule
let hashModule: HashModule
const loadAction = async (): Promise<ActionModule> =>
  (await import(/* @vite-ignore */ actionPath)) as ActionModule
const loadHash = async (): Promise<HashModule> =>
  (await import(/* @vite-ignore */ hashPath)) as HashModule

const uuid = '00000000-0000-4000-8000-000000000001'
const hash = 'a'.repeat(64)
const proposal = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  proposalId: uuid,
  requestId: uuid,
  action: 'inbox.mark_read',
  params: { itemId: 'welcome' },
  payloadHash: hash,
  ...overrides,
})
const accepts = (schema: Schema, value: unknown): boolean => schema.safeParse(value).success

describe('proposal wire shape', () => {
  beforeEach(async () => {
    action = await loadAction()
  })

  it('accepts the exact action:proposed payload and its UUID/hash fields', () => {
    // pins: a proposal for the alpha action is request-bound, uuid-bound and hash-bound
    expect(accepts(action.proposalSchema, proposal())).toBe(true)
    expect(
      accepts(action.actionPayloadSchema, {
        action: 'inbox.mark_read',
        params: { itemId: 'welcome' },
      }),
    ).toBe(true)
  })

  it.each([
    ['welcome'], // pins: the seeded inbox id is a valid target
    ['inbox-first-run'], // pins: hyphens stay valid, no trimming/coercion
    ['A_b-9'], // pins: the documented alphabet is accepted verbatim
    ['a'.repeat(32)], // pins: the 32-character boundary is inclusive
  ])('accepts itemId %s without rewriting it', (itemId) => {
    // pins: valid target ids survive creation unchanged
    expect(accepts(action.proposalSchema, proposal({ params: { itemId } }))).toBe(true)
  })

  it.each([
    ['', 'empty'], // pins: an empty target is never displayed or executed
    ['a'.repeat(33), '33 chars'], // pins: no clipped/ambiguous long ids
    ['has space', 'space'], // pins: no whitespace/control ambiguity
    ['has.dot', 'dot'], // pins: the closed alphabet is enforced
    ['has/slash', 'slash'], // pins: no path-like target ids
    ['é', 'non-ascii'], // pins: no unicode lookalike target ids
    ['line\nbreak', 'newline'], // pins: no control characters in the id
    [' welcome', 'leading space'], // pins: no trimming that could change the target
  ])('rejects itemId %s (%s)', (itemId) => {
    // pins: an invalid target is rejected, never displayed clipped or coerced
    expect(accepts(action.proposalSchema, proposal({ params: { itemId } }))).toBe(false)
  })

  it.each([
    ['unknown top-level key', { extra: true }], // pins: unknown proposal keys are rejected
    ['unknown params key', { params: { itemId: 'welcome', extra: true } }], // pins: params stay exact
    ['unknown action', { action: 'inbox.delete' }], // pins: the action set is closed
    ['missing action', { action: undefined }], // pins: an action is mandatory
    ['params not an object', { params: 'welcome' }], // pins: params cannot smuggle a scalar
    ['missing hash', { payloadHash: undefined }], // pins: every proposal carries its binding hash
  ])('rejects a proposal with %s', (_name, overrides) => {
    // pins: model/renderer text cannot widen the proposal contract
    expect(accepts(action.proposalSchema, proposal(overrides))).toBe(false)
  })

  it.each([
    ['not-a-uuid', 'not-a-uuid'], // pins: proposal ids are UUIDs, never model text
    ['v1 UUID', '6ba7b810-9dad-11d1-80b4-00c04fd430c8'], // pins: the nonce is a v4 UUID
  ])('rejects a %s proposalId', (_name, proposalId) => {
    // pins: the binding nonce is main-generated v4, not renderer/model chosen
    expect(accepts(action.proposalSchema, proposal({ proposalId }))).toBe(false)
  })

  it.each([
    ['not-a-uuid', 'not-a-uuid'], // pins: the proposal stays tied to one ask invocation
    ['v1 UUID', '6ba7b810-9dad-11d1-80b4-00c04fd430c8'], // pins: request ids keep #39's shape
  ])('rejects a %s requestId', (_name, requestId) => {
    // pins: a proposal cannot outlive/naming an ask that never existed
    expect(accepts(action.proposalSchema, proposal({ requestId }))).toBe(false)
  })

  it.each([
    ['uppercase hex', 'A'.repeat(64)], // pins: the hash format is lowercase hex
    ['too short', 'a'.repeat(63)], // pins: the hash is a full SHA-256 digest
    ['not hex', 'z'.repeat(64)], // pins: arbitrary text cannot stand in for the hash
  ])('rejects a %s payloadHash', (_name, payloadHash) => {
    // pins: a malformed binding hash cannot reach the main comparison
    expect(accepts(action.proposalSchema, proposal({ payloadHash }))).toBe(false)
  })
})

describe('approve and dismiss requests', () => {
  beforeEach(async () => {
    action = await loadAction()
  })

  const request = { proposalId: uuid, payloadHash: hash }

  it.each([
    ['approve', 'approveActionRequestSchema'], // pins: approve echoes only id + hash
    ['dismiss', 'dismissActionRequestSchema'], // pins: dismiss echoes only id + hash
  ] as const)('%s accepts proposalId and payloadHash only', (_name, schemaName) => {
    // pins: no requestId means the renderer cannot name an ask/window it does not own
    expect(accepts(action[schemaName], request)).toBe(true)
  })

  it.each([
    ['approve', 'approveActionRequestSchema'], // pins: approve is not an ask invocation
    ['dismiss', 'dismissActionRequestSchema'], // pins: dismiss is not an ask invocation
  ] as const)('%s rejects a requestId, params or extra key', (_name, schemaName) => {
    // pins: a compromised renderer cannot add authority to the invoke
    for (const extra of [
      { requestId: uuid },
      { params: { itemId: 'welcome' } },
      { action: 'inbox.mark_read' },
      { autoConfirm: true }, // pins: the renderer cannot set the E2E auto-confirm env
      { extra: true },
    ]) {
      expect(accepts(action[schemaName], { ...request, ...extra })).toBe(false)
    }
    expect(accepts(action[schemaName], { proposalId: uuid })).toBe(false) // pins: the hash is required
    expect(accepts(action[schemaName], { payloadHash: hash })).toBe(false) // pins: the id is required
  })
})

describe('approve and dismiss responses', () => {
  beforeEach(async () => {
    action = await loadAction()
  })

  it.each([
    ['executed'], // pins: success is only reported for a committed execution
    ['cancelled'], // pins: native refusal is a successful, non-executing outcome
  ])('approve reports status %s with the same proposalId', (status) => {
    // pins: the response cannot label a refused proposal as success
    expect(accepts(action.approveActionDataSchema, { proposalId: uuid, status })).toBe(true)
  })

  it('dismiss reports dismissed with the same proposalId', () => {
    // pins: dismissal is distinct from execution and cancellation
    expect(accepts(action.dismissActionDataSchema, { proposalId: uuid, status: 'dismissed' })).toBe(
      true,
    )
    expect(accepts(action.dismissActionDataSchema, { proposalId: uuid, status: 'executed' })).toBe(
      false,
    )
  })

  it.each([
    [
      'approve with dismissed status',
      'approveActionDataSchema',
      { proposalId: uuid, status: 'dismissed' },
    ], // pins: no status crosses response kinds
    [
      'dismiss with executed status',
      'dismissActionDataSchema',
      { proposalId: uuid, status: 'executed' },
    ], // pins: dismissal never claims an effect
    [
      'response with an extra field',
      'approveActionDataSchema',
      { proposalId: uuid, status: 'executed', extra: true },
    ], // pins: responses are strict too
  ] as const)('rejects %s', (_name, schemaName, value) => {
    // pins: a typed response cannot be widened by an extra field
    expect(accepts(action[schemaName], value)).toBe(false)
  })
})

describe('payload hash', () => {
  beforeEach(async () => {
    hashModule = await loadHash()
  })

  it('is lowercase SHA-256 of canonicalJson exactly over { action, params }', () => {
    // pins: the hash binds the exact action and parameters, key order included
    const expected = createHash('sha256')
      .update(canonicalJson({ action: 'inbox.mark_read', params: { itemId: 'welcome' } }), 'utf8')
      .digest('hex')
    expect(expected).toBe('8463a8a25a80f2fda692c1e61557e413fb641bfd96a1c4fd5a7b0ffff4b5b204')
    expect(
      hashModule.actionPayloadHash({ action: 'inbox.mark_read', params: { itemId: 'welcome' } }),
    ).toBe(expected)
  })

  it.each([
    ['itemId', { action: 'inbox.mark_read', params: { itemId: 'inbox-first-run' } }], // pins: changing the target changes the hash
    ['extra params key', { action: 'inbox.mark_read', params: { itemId: 'welcome', extra: true } }], // pins: added parameters change the hash
  ])('a mutated %s never matches the stored hash', (_name, payload) => {
    // pins: the main boundary recomputes the hash and refuses a changed payload
    const stored = hashModule.actionPayloadHash({
      action: 'inbox.mark_read',
      params: { itemId: 'welcome' },
    })
    const mutated = hashModule.actionPayloadHash(payload)
    expect(mutated).not.toBe(stored)
    expect(mutated).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('IPC error codes (D75)', () => {
  // The exact list before #41; code may only be appended after this prefix.
  const prior = [
    'INVALID_PAYLOAD',
    'UNTRUSTED_SENDER',
    'INTERNAL',
    'MODEL_NOT_CONFIGURED',
    'MODEL_TIMEOUT',
    'MODEL_UNAUTHORIZED',
    'MODEL_RATE_LIMITED',
    'MODEL_INVALID_RESPONSE',
    'MODEL_NETWORK',
    'MODEL_PROVIDER_ERROR',
    'WORKBOOK_NO_DATA_SOURCE',
    'WORKBOOK_FILE_MISSING',
    'WORKBOOK_INVALID',
    'UPDATE_NOT_CONFIGURED',
    'UPDATE_FEED_INSECURE',
    'UPDATE_IN_PROGRESS',
    'NO_UPDATE_AVAILABLE',
    'NO_UPDATE_DOWNLOADED',
    'UPDATE_CHECK_FAILED',
    'UPDATE_DOWNLOAD_FAILED',
    'UPDATE_INSTALL_UNSUPPORTED',
    'ASK_QUEUE_FULL',
  ] as const

  it('appends ACTION_UNAVAILABLE without reordering or duplicating existing codes', () => {
    // pins: #41's new refusal code is appended, so no existing code changes meaning
    const options = [...ipcErrorCodeSchema.options]
    expect(options.slice(0, prior.length)).toEqual([...prior])
    expect(options.slice(prior.length)).toContain('ACTION_UNAVAILABLE')
    expect(options.slice(prior.length)).toContain('INBOX_UNAVAILABLE')
    expect(new Set(options).size).toBe(options.length)
  })
})
