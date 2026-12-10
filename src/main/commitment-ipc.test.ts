// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { Commitment } from '../shared/commitment'
import { handleCommitmentListRequest } from './ipc'
import type { NavigationTargets } from './security'

const navigationTargets: NavigationTargets = {
  devServerUrl: undefined,
  appFileUrl: 'file:///app/index.html',
}
const READER = 'file:///app/index.html'

const commitment: Commitment = {
  id: '00000000-0000-4000-8000-000000000001',
  text: 'Send the invoice · 日本語',
  status: 'active',
  createdAt: 1_772_611_200_000,
  updatedAt: 1_772_611_200_000,
}

describe('commitment:list', () => {
  it('refuses a sender that is not the app renderer', () => {
    const listCommitments = vi.fn(() => ({ ok: true as const, data: [] }))
    expect(
      handleCommitmentListRequest({
        senderUrl: 'https://evil.example/',
        payload: {},
        navigationTargets,
        listCommitments,
      }),
    ).toEqual({
      ok: false,
      error: {
        code: 'UNTRUSTED_SENDER',
        message: 'The request did not come from the app renderer.',
      },
    })
    expect(listCommitments).not.toHaveBeenCalled()
  })

  it('refuses a payload with anything in it', () => {
    const listCommitments = vi.fn(() => ({ ok: true as const, data: [] }))
    const result = handleCommitmentListRequest({
      senderUrl: READER,
      payload: { text: 'x' },
      navigationTargets,
      listCommitments,
    })
    expect(result.ok).toBe(false)
    expect(listCommitments).not.toHaveBeenCalled()
  })

  it('returns the rows unchanged, unicode included', () => {
    expect(
      handleCommitmentListRequest({
        senderUrl: READER,
        payload: {},
        navigationTargets,
        listCommitments: () => ({ ok: true, data: [commitment] }),
      }),
    ).toEqual({ ok: true, data: [commitment] })
  })

  it('passes a store refusal through unchanged', () => {
    expect(
      handleCommitmentListRequest({
        senderUrl: READER,
        payload: {},
        navigationTargets,
        listCommitments: () => ({
          ok: false,
          error: { code: 'COMMITMENTS_UNAVAILABLE', message: 'Nothing could be read.' },
        }),
      }),
    ).toEqual({
      ok: false,
      error: { code: 'COMMITMENTS_UNAVAILABLE', message: 'Nothing could be read.' },
    })
  })
})
