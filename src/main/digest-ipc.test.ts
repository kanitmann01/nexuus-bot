// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { Commitment, Digest } from '../shared/digest'
import { CommitmentsError } from './digest/commitments-store'
import { handleCommitmentRequest, handleDigestRequest } from './ipc'
import type { NavigationTargets } from './security'

const navigationTargets: NavigationTargets = {
  devServerUrl: undefined,
  appFileUrl: 'file:///app/index.html',
}

const READER = 'file:///app/index.html'

const commitment: Commitment = {
  id: '00000000-0000-4000-8000-000000000001',
  text: 'Send the invoice',
  status: 'active',
  createdAt: 1_772_611_200_000,
  updatedAt: 1_772_611_200_000,
}

const digest: Digest = {
  generatedAt: 1_772_611_200_000,
  note: '1 commitment in your digest.',
  commitments: [commitment],
  changes: [],
  sources: [
    { id: 'workbook', status: 'quiet', count: 0, note: 'No workbook changes.' },
    { id: 'calendar', status: 'quiet', count: 0, note: 'Nothing on the calendar.' },
    { id: 'mail', status: 'quiet', count: 0, note: 'No unread messages.' },
  ],
}

describe('digest:get', () => {
  it('refuses a sender that is not the app renderer', async () => {
    const readDigest = vi.fn<(omitEntries: readonly string[]) => Promise<Digest>>()
    expect(
      await handleDigestRequest({
        senderUrl: 'https://evil.example/',
        payload: { omitEntries: [] },
        navigationTargets,
        readDigest,
      }),
    ).toEqual({
      ok: false,
      error: {
        code: 'UNTRUSTED_SENDER',
        message: 'The request did not come from the app renderer.',
      },
    })
    expect(readDigest).not.toHaveBeenCalled()
  })

  it.each([
    ['an unknown extra key', { omitEntries: [], extra: true }],
    ['an entry that is not a string', { omitEntries: [1] }],
    ['no omitEntries at all', {}],
  ])('refuses %s', async (_name, payload) => {
    const readDigest = vi.fn<(omitEntries: readonly string[]) => Promise<Digest>>()
    const result = await handleDigestRequest({
      senderUrl: READER,
      payload,
      navigationTargets,
      readDigest,
    })
    expect(result.ok).toBe(false)
    expect(readDigest).not.toHaveBeenCalled()
  })

  it('returns the digest the main process read', async () => {
    expect(
      await handleDigestRequest({
        senderUrl: READER,
        payload: { omitEntries: [] },
        navigationTargets,
        readDigest: async () => digest,
      }),
    ).toEqual({ ok: true, data: digest })
  })

  it('passes the omitted entries to the reader', async () => {
    const readDigest = vi.fn(async () => digest)
    await handleDigestRequest({
      senderUrl: READER,
      payload: { omitEntries: ['workbook:changed:row-1', 'mail:m-1'] },
      navigationTargets,
      readDigest,
    })
    expect(readDigest).toHaveBeenCalledWith(['workbook:changed:row-1', 'mail:m-1'])
  })

  it('keeps a commitments failure typed instead of calling it internal', async () => {
    expect(
      await handleDigestRequest({
        senderUrl: READER,
        payload: { omitEntries: [] },
        navigationTargets,
        readDigest: async () => {
          throw new CommitmentsError('COMMITMENTS_UNAVAILABLE', 'Nothing could be read.')
        },
      }),
    ).toEqual({
      ok: false,
      error: { code: 'COMMITMENTS_UNAVAILABLE', message: 'Nothing could be read.' },
    })
  })
})

const commitmentInput = {
  senderUrl: READER,
  navigationTargets,
  addCommitment: () => ({ ok: true as const, data: commitment }),
  completeCommitment: () => ({
    ok: true as const,
    data: { ...commitment, status: 'done' as const },
  }),
  dismissCommitment: () => ({
    ok: true as const,
    data: { ...commitment, status: 'dismissed' as const },
  }),
}

describe('commitment mutations', () => {
  it.each([
    ['add', { text: 'Send the invoice' }, 'active'],
    ['complete', { id: commitment.id }, 'done'],
    ['dismiss', { id: commitment.id }, 'dismissed'],
  ] as const)('%s validates and returns the changed row', async (operation, payload, status) => {
    const result = await handleCommitmentRequest({ ...commitmentInput, operation, payload })
    expect(result).toEqual({ ok: true, data: { ...commitment, status } })
  })

  it('routes each operation to its own dependency', async () => {
    const addCommitment = vi.fn(() => ({ ok: true as const, data: commitment }))
    const completeCommitment = vi.fn(() => ({ ok: true as const, data: commitment }))
    const dismissCommitment = vi.fn(() => ({ ok: true as const, data: commitment }))
    const deps = { ...commitmentInput, addCommitment, completeCommitment, dismissCommitment }
    await handleCommitmentRequest({ ...deps, operation: 'add', payload: { text: 'x' } })
    await handleCommitmentRequest({
      ...deps,
      operation: 'complete',
      payload: { id: commitment.id },
    })
    await handleCommitmentRequest({ ...deps, operation: 'dismiss', payload: { id: commitment.id } })
    expect(addCommitment).toHaveBeenCalledWith('x')
    expect(completeCommitment).toHaveBeenCalledWith(commitment.id)
    expect(dismissCommitment).toHaveBeenCalledWith(commitment.id)
  })

  it('refuses an untrusted sender before touching the store', async () => {
    const addCommitment = vi.fn(() => ({ ok: true as const, data: commitment }))
    const result = await handleCommitmentRequest({
      ...commitmentInput,
      addCommitment,
      operation: 'add',
      payload: { text: 'x' },
      senderUrl: null,
    })
    expect(result.ok).toBe(false)
    expect(addCommitment).not.toHaveBeenCalled()
  })

  it('refuses a blank text and a malformed id', async () => {
    expect(
      await handleCommitmentRequest({
        ...commitmentInput,
        operation: 'add',
        payload: { text: '   ' },
      }),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })
    expect(
      await handleCommitmentRequest({
        ...commitmentInput,
        operation: 'complete',
        payload: { id: 'not-a-uuid' },
      }),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })
  })

  it('passes a store refusal through unchanged', async () => {
    const result = await handleCommitmentRequest({
      ...commitmentInput,
      operation: 'dismiss',
      payload: { id: commitment.id },
      dismissCommitment: () => ({
        ok: false,
        error: { code: 'COMMITMENT_NOT_ACTIVE', message: 'Already finished.' },
      }),
    })
    expect(result).toEqual({
      ok: false,
      error: { code: 'COMMITMENT_NOT_ACTIVE', message: 'Already finished.' },
    })
  })
})
