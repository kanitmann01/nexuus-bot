// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { KeyCommitment } from '../../shared/key-commitment'
import {
  handleKeyCommitmentCheckRequest,
  handleKeyCommitmentRequest,
  handleOwnerCommitmentRequest,
} from '../ipc'

const APP_URL = 'file:///C:/app/out/renderer/index.html'
const navigationTargets = { appFileUrl: APP_URL, devServerUrl: undefined }
const ID = '11111111-1111-4111-8111-111111111111'

const readModel: KeyCommitment = {
  connected: true,
  meeting: { uid: 'evt-1', summary: 'Budget review', startsAt: 1, endsAt: 2, attendeeCount: 3 },
  breakdown: { subtasks: ['Read the pack'], followups: [], fallback: false },
  subtaskChecks: [{ idx: 0, text: 'Read the pack', deadline: '', checked: false }],
  followupChecks: [],
  entries: [{ source: 'calendar', idx: 0, text: 'Read the pack', checked: false }],
  ownerCommitments: [],
  setAsideCommitments: [],
}

describe('handleKeyCommitmentRequest', () => {
  it('answers a trusted sender with the read model, no names or locations in it', async () => {
    const read = vi.fn(async () => readModel)
    const result = await handleKeyCommitmentRequest({
      senderUrl: APP_URL,
      payload: { refresh: true },
      navigationTargets,
      keyCommitment: { read, toggleCheck: () => true },
    })
    expect(result).toEqual({ ok: true, data: readModel })
    expect(read).toHaveBeenCalledWith(true)
    const wire = JSON.stringify(result)
    expect(wire).not.toContain('attendeeNames')
    expect(wire).not.toContain('location')
  })

  it('rejects foreign senders and bad payloads before reading', async () => {
    const read = vi.fn(async () => readModel)
    const keyCommitment = { read, toggleCheck: () => true }
    expect(
      await handleKeyCommitmentRequest({
        senderUrl: 'https://evil.example/',
        payload: {},
        navigationTargets,
        keyCommitment,
      }),
    ).toEqual({ ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } })
    expect(
      await handleKeyCommitmentRequest({
        senderUrl: APP_URL,
        payload: { refresh: 'yes' },
        navigationTargets,
        keyCommitment,
      }),
    ).toEqual({ ok: false, error: { code: 'INVALID_PAYLOAD', message: expect.any(String) } })
    expect(read).not.toHaveBeenCalled()
  })
})

describe('handleKeyCommitmentCheckRequest', () => {
  it('persists a check for a tracked event and refuses untracked steps', async () => {
    const toggleCheck = vi.fn(() => true)
    expect(
      await handleKeyCommitmentCheckRequest({
        senderUrl: APP_URL,
        payload: { eventId: 'evt-1', idx: 3, checked: true },
        navigationTargets,
        keyCommitment: { read: async () => readModel, toggleCheck },
      }),
    ).toEqual({ ok: true, data: { saved: true } })
    expect(toggleCheck).toHaveBeenCalledWith({ eventId: 'evt-1', idx: 3, checked: true })

    expect(
      await handleKeyCommitmentCheckRequest({
        senderUrl: APP_URL,
        payload: { eventId: 'evt-1', idx: 0, checked: true },
        navigationTargets,
        keyCommitment: { read: async () => readModel, toggleCheck: () => false },
      }),
    ).toEqual({
      ok: false,
      error: { code: 'CALENDAR_UNAVAILABLE', message: expect.any(String) },
    })
  })

  it('rejects an out-of-range position before touching the store', async () => {
    const toggleCheck = vi.fn(() => true)
    expect(
      await handleKeyCommitmentCheckRequest({
        senderUrl: APP_URL,
        payload: { eventId: 'evt-1', idx: 9, checked: true },
        navigationTargets,
        keyCommitment: { read: async () => readModel, toggleCheck },
      }),
    ).toEqual({ ok: false, error: { code: 'INVALID_PAYLOAD', message: expect.any(String) } })
    expect(toggleCheck).not.toHaveBeenCalled()
  })
})

describe('handleOwnerCommitmentRequest (direct owner actions)', () => {
  const actions = {
    add: vi.fn(() => ({
      ok: true as const,
      data: { id: ID, text: 'Book it', status: 'active' as const, createdAt: 1, updatedAt: 1 },
    })),
    edit: vi.fn(() => ({
      ok: true as const,
      data: { id: ID, text: 'Edited', status: 'active' as const, createdAt: 1, updatedAt: 2 },
    })),
    setStatus: vi.fn(() => ({
      ok: true as const,
      data: { id: ID, text: 'Book it', status: 'done' as const, createdAt: 1, updatedAt: 2 },
    })),
    reopen: vi.fn(() => ({
      ok: true as const,
      data: { id: ID, text: 'Book it', status: 'active' as const, createdAt: 1, updatedAt: 3 },
    })),
  }

  it('routes add, edit, set-status and reopen without any proposal step', () => {
    expect(
      handleOwnerCommitmentRequest({
        senderUrl: APP_URL,
        payload: { text: 'Book it' },
        navigationTargets,
        op: 'add',
        actions,
      }).ok,
    ).toBe(true)
    expect(actions.add).toHaveBeenCalledWith('Book it')
    expect(
      handleOwnerCommitmentRequest({
        senderUrl: APP_URL,
        payload: { id: ID, text: 'Edited' },
        navigationTargets,
        op: 'edit',
        actions,
      }).ok,
    ).toBe(true)
    expect(
      handleOwnerCommitmentRequest({
        senderUrl: APP_URL,
        payload: { id: ID, status: 'dismissed' },
        navigationTargets,
        op: 'set-status',
        actions,
      }).ok,
    ).toBe(true)
    expect(actions.setStatus).toHaveBeenCalledWith({ id: ID, status: 'dismissed' })
    expect(
      handleOwnerCommitmentRequest({
        senderUrl: APP_URL,
        payload: { id: ID },
        navigationTargets,
        op: 'reopen',
        actions,
      }).ok,
    ).toBe(true)
    expect(actions.reopen).toHaveBeenCalledWith(ID)
  })

  it('rejects foreign senders before any action runs', () => {
    const add = vi.fn(actions.add)
    expect(
      handleOwnerCommitmentRequest({
        senderUrl: null,
        payload: { text: 'Book it' },
        navigationTargets,
        op: 'add',
        actions: { ...actions, add },
      }),
    ).toEqual({ ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } })
    expect(add).not.toHaveBeenCalled()
  })
})
