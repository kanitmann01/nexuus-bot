import { describe, expect, it } from 'vitest'
import { type ActionPayload, actionPayloadSchema, proposalSchema, proposalTarget } from './action'

const COMMITMENT = '00000000-0000-4000-8000-000000000001'
const base = {
  proposalId: '00000000-0000-4000-8000-000000000002',
  requestId: '00000000-0000-4000-8000-000000000003',
  payloadHash: 'a'.repeat(64),
}
const accepts = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success

describe('the commitment actions', () => {
  it.each([
    [{ action: 'commitment.add', params: { text: 'Send the invoice' } }, 'Send the invoice'],
    [{ action: 'commitment.complete', params: { commitmentId: COMMITMENT } }, COMMITMENT],
    [{ action: 'commitment.dismiss', params: { commitmentId: COMMITMENT } }, COMMITMENT],
  ])('accepts %j as a payload and a proposal, and names its target', (payload, target) => {
    expect(accepts(actionPayloadSchema, payload)).toBe(true)
    expect(accepts(proposalSchema, { ...base, ...payload })).toBe(true)
    expect(proposalTarget(payload as ActionPayload)).toBe(target)
  })

  it.each([
    ['a change carrying text', { action: 'commitment.complete', params: { text: 'x' } }],
    ['an add carrying an id', { action: 'commitment.add', params: { commitmentId: COMMITMENT } }],
    ['empty text', { action: 'commitment.add', params: { text: '   ' } }],
    ['text past the cap', { action: 'commitment.add', params: { text: '👍'.repeat(281) } }],
    [
      'an id that is not a uuid',
      { action: 'commitment.dismiss', params: { commitmentId: 'welcome' } },
    ],
  ])('rejects %s', (_name, payload) => {
    expect(accepts(actionPayloadSchema, payload)).toBe(false)
    expect(accepts(proposalSchema, { ...base, ...payload })).toBe(false)
  })
})
