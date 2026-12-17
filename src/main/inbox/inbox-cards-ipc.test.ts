// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { handleSettingsSet } from '../ipc'
import { createInboxCardsApi, type InboxCardsApi } from './inbox-card-service'
import {
  handleInboxCardAccept,
  handleInboxCardDismiss,
  handleInboxCardEdit,
  handleInboxCardMoreInfo,
  handleInboxCardRestore,
  handleInboxCardSeen,
  handleInboxCardSnooze,
  handleInboxCards,
} from './inbox-cards-ipc'

const appFileUrl = 'file:///C:/app/out/renderer/index.html'
const navigationTargets = { appFileUrl, devServerUrl: undefined }

let directory: string
let database: DatabaseHandle
let cards: InboxCardsApi
let cardId: string
const owner = {}

const input = (payload: unknown, overrides: Record<string, unknown> = {}) => ({
  senderUrl: appFileUrl,
  owner,
  payload,
  navigationTargets,
  cards,
  ...overrides,
})

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'nexuus-inbox-cards-ipc-'))
  database = openDatabase(join(directory, 'data'))
  cards = createInboxCardsApi(database, { now: () => new Date(2026, 11, 13, 10, 0, 0, 0) })
  const added = cards.add({
    kind: 'suggestion',
    origin: 'ipc-test',
    title: 'A suggestion',
    body: 'Body.',
    actionLabel: 'Accept',
  })
  if (added.outcome !== 'added') throw new Error('expected added')
  cardId = added.card.id
})

afterEach(() => {
  database.close()
  rmSync(directory, { recursive: true, force: true })
})

describe('inbox card IPC', () => {
  it('trusts the sender first, then validates strictly', () => {
    expect(handleInboxCards(input(undefined, { senderUrl: 'https://evil.example' }))).toEqual({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) },
    })
    expect(handleInboxCardAccept(input({ id: 'x', extra: true }))).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
    })
    expect(handleInboxCardSnooze(input({ id: cardId, until: 'next-week' })).ok).toBe(false)
    expect(handleInboxCardEdit(input({ id: cardId, draft: 'x'.repeat(4001) })).ok).toBe(false)
    expect(handleInboxCards(input({ unexpected: true })).ok).toBe(false)
  })

  it('lists, edits, snoozes, takes more-info, dismisses and restores through the bridge', () => {
    const listed = handleInboxCards(input(undefined))
    expect(listed.ok).toBe(true)
    if (listed.ok) expect(listed.data.waiting.map((c) => c.id)).toEqual([cardId])

    const edited = handleInboxCardEdit(input({ id: cardId, draft: 'Trimmed draft' }))
    expect(edited.ok && edited.data.outcome).toBe('edited')

    const snoozed = handleInboxCardSnooze(input({ id: cardId, until: 'hour' }))
    expect(snoozed.ok && snoozed.data.outcome).toBe('snoozed')
    expect(handleInboxCards(input(undefined))).toMatchObject({
      ok: true,
      data: { waiting: [] },
    })

    const more = handleInboxCardMoreInfo(input({ id: cardId, instruction: 'Why?' }))
    expect(more.ok && more.data.outcome).toBe('more-info')

    const dismissed = handleInboxCardDismiss(input({ id: cardId }))
    expect(dismissed.ok && dismissed.data.outcome).toBe('decided')
    const replay = handleInboxCardAccept(input({ id: cardId }))
    expect(replay.ok && replay.data).toMatchObject({ outcome: 'already-decided' })

    const restored = handleInboxCardRestore(input({ id: cardId }))
    expect(restored.ok && restored.data.outcome).toBe('restored')
    const visible = handleInboxCards(input(undefined))
    if (!visible.ok || !visible.data.newSinceLooked) throw new Error('Expected a displayed count')
    const request = { receipt: visible.data.newSinceLooked.receipt }
    expect(handleInboxCardSeen(input(request))).toEqual({
      ok: true,
      data: { acknowledged: true },
    })
    expect(handleInboxCardSeen(input(request))).toMatchObject({
      ok: true,
      data: { acknowledged: false },
    })
    expect(handleInboxCardSeen(input({ unexpected: true })).ok).toBe(false)
    expect(handleInboxCardSeen(input(undefined, { senderUrl: 'https://evil.example' })).ok).toBe(
      false,
    )
    expect(handleInboxCardRestore(input({ id: 'missing-card' }))).toMatchObject({
      ok: true,
      data: { outcome: 'gone', card: null },
    })
  })

  it('now accepts quiet_hours and daily_cap in settings', () => {
    for (const payload of [
      { key: 'quiet_hours', value: false },
      { key: 'daily_cap', value: 0 },
      { key: 'daily_cap', value: 1 },
    ]) {
      const result = handleSettingsSet({
        senderUrl: appFileUrl,
        payload,
        navigationTargets,
        database,
      })
      expect(result.ok, JSON.stringify(payload)).toBe(true)
    }
    expect(
      handleSettingsSet({
        senderUrl: appFileUrl,
        payload: { key: 'daily_cap', value: 2 },
        navigationTargets,
        database,
      }).ok,
    ).toBe(false)
  })
})
