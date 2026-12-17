// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { INBOX_CARD_NEW_CAP } from '../../shared/inbox-cards'
import { type ActivityEventInput, listActivity } from '../activity/activity-store'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { DATA_SOURCE_SETTING_KEY, getSetting, setSetting } from '../database/settings-repository'
import { createSampleDeskApi } from '../sample-desk'
import type { createDefaultCardHandlers } from './inbox-card-handlers'
import { createInboxCardsApi, type InboxCardsApi } from './inbox-card-service'

const SENTINEL_TITLE = 'SENTINEL-TITLE-9f3'
const SENTINEL_BODY = 'SENTINEL-BODY-9f3'

let directory: string
let dataDirectory: string
let database: DatabaseHandle
let clock: Date
const activityEvents: ActivityEventInput[] = []

const now = (): Date => clock
const recorder = { record: (event: ActivityEventInput) => activityEvents.push(event) }

const makeApi = (overrides?: {
  handlers?: ReturnType<typeof createDefaultCardHandlers>
}): InboxCardsApi =>
  createInboxCardsApi(database, { now, activity: recorder, handlers: overrides?.handlers })

const cardInput = (overrides: Record<string, unknown> = {}) => ({
  kind: 'suggestion',
  origin: 'test-producer',
  title: 'A small suggestion',
  body: 'Some plain advice.',
  actionLabel: 'Accept',
  ...overrides,
})

const ledgerRows = (): { day: string; card_count: number; digest: number }[] =>
  database.sqlite
    .prepare('SELECT day, card_count, digest FROM inbox_notifications ORDER BY notified_at, day')
    .all() as { day: string; card_count: number; digest: number }[]

const feedbackRows = (): { kind: string; action: string; item_id: string; proposal_id: string }[] =>
  database.sqlite
    .prepare('SELECT kind, action, item_id, proposal_id FROM feedback_events ORDER BY created_at')
    .all() as { kind: string; action: string; item_id: string; proposal_id: string }[]

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'nexuus-inbox-cards-'))
  dataDirectory = join(directory, 'data')
  database = openDatabase(dataDirectory)
  clock = new Date(2026, 11, 13, 10, 0, 0, 0)
  activityEvents.length = 0
})

afterEach(() => {
  database.close()
  rmSync(directory, { recursive: true, force: true })
})

describe('card store lifecycle', () => {
  it('refuses a card without an origin and over the text bounds', () => {
    const api = makeApi()
    expect(api.add(cardInput({ origin: '  ' }))).toEqual({
      outcome: 'invalid',
      reason: expect.any(String),
    })
    expect(api.add(cardInput({ title: 'x'.repeat(201) })).outcome).toBe('invalid')
    expect(api.list().waiting).toHaveLength(0)
  })

  it('accepts once: one feedback row, replay refused with current state, no second effect', () => {
    const api = makeApi()
    const added = api.add(cardInput({ title: SENTINEL_TITLE, body: SENTINEL_BODY }))
    if (added.outcome !== 'added') throw new Error('expected added')
    const id = added.card.id

    const first = api.accept(id)
    expect(first.outcome).toBe('decided')
    expect(first.card?.status).toBe('accepted')
    expect(feedbackRows()).toEqual([
      { kind: 'accepted', action: 'card.suggestion', item_id: id, proposal_id: id },
    ])
    // The decision shows exactly once on the trail, with the content-free id only.
    const trail = listActivity(database.sqlite, { kind: 'Decision', search: id })
    expect(trail.rows).toHaveLength(1)
    expect(trail.rows[0]?.target).toBe(id)
    expect(JSON.stringify(trail.rows)).not.toContain(SENTINEL_TITLE)
    expect(JSON.stringify(trail.rows)).not.toContain(SENTINEL_BODY)
    expect(JSON.stringify(feedbackRows())).not.toContain(SENTINEL_TITLE)
    expect(JSON.stringify(feedbackRows())).not.toContain(SENTINEL_BODY)

    const replay = api.accept(id)
    expect(replay.outcome).toBe('already-decided')
    expect(replay.card?.id).toBe(id)
    expect(replay.card?.status).toBe('accepted')
    expect(api.dismiss(id).outcome).toBe('already-decided')
    expect(feedbackRows()).toHaveLength(1)
  })

  it('dismisses once, restores within 30 days, and writes id-only activity', () => {
    const api = makeApi()
    const added = api.add(cardInput({ title: SENTINEL_TITLE, body: SENTINEL_BODY }))
    if (added.outcome !== 'added') throw new Error('expected added')
    const id = added.card.id
    expect(api.dismiss(id).outcome).toBe('decided')
    expect(api.dismiss(id).outcome).toBe('already-decided')
    expect(feedbackRows()).toEqual([
      { kind: 'dismissed', action: 'card.suggestion', item_id: id, proposal_id: id },
    ])

    clock = new Date(clock.getTime() + 29 * 24 * 60 * 60_000)
    const restored = api.restore(id)
    expect(restored.outcome).toBe('restored')
    expect(restored.card?.status).toBe('waiting')
    const restoredEvent = activityEvents.find((e) => e.action === 'card-restored')
    expect(restoredEvent).toMatchObject({ kind: 'Agent', target: id, detailCode: 'suggestion' })
    expect(JSON.stringify(activityEvents)).not.toContain(SENTINEL_TITLE)
    expect(JSON.stringify(activityEvents)).not.toContain(SENTINEL_BODY)
  })

  it('prunes a dismissed card after 30 days and restore says gone plainly; accepted rows stay', () => {
    const api = makeApi()
    const gone = api.add(cardInput())
    const kept = api.add(cardInput())
    if (gone.outcome !== 'added' || kept.outcome !== 'added') throw new Error('expected added')
    api.dismiss(gone.card.id)
    api.accept(kept.card.id)

    clock = new Date(clock.getTime() + 31 * 24 * 60 * 60_000)
    const listed = api.list()
    expect(listed.dismissed.map((c) => c.id)).not.toContain(gone.card.id)
    expect(api.restore(gone.card.id)).toMatchObject({ outcome: 'gone', card: null })
    const keptRow = database.sqlite
      .prepare('SELECT status FROM inbox_cards WHERE id = ?')
      .get(kept.card.id) as { status: string }
    expect(keptRow.status).toBe('accepted')
  })

  it('restore window runs from dismissal, not creation: old card dismissed recently restores', () => {
    const api = makeApi()
    const added = api.add(cardInput())
    if (added.outcome !== 'added') throw new Error('expected added')
    // Created long ago; only the dismissal time starts the 30 day window.
    clock = new Date(clock.getTime() + 40 * 24 * 60 * 60_000)
    expect(api.dismiss(added.card.id).outcome).toBe('decided')
    clock = new Date(clock.getTime() + 29 * 24 * 60 * 60_000)
    const restored = api.restore(added.card.id)
    expect(restored.outcome).toBe('restored')
    expect(restored.card?.status).toBe('waiting')
  })

  it('restore window runs from dismissal: recently created card dismissed long ago is gone', () => {
    const api = makeApi()
    const added = api.add(cardInput())
    if (added.outcome !== 'added') throw new Error('expected added')
    expect(api.dismiss(added.card.id).outcome).toBe('decided')
    // No list in between: restore itself prunes and reports gone plainly.
    clock = new Date(clock.getTime() + 31 * 24 * 60 * 60_000)
    expect(api.restore(added.card.id)).toMatchObject({ outcome: 'gone', card: null })
    const row = database.sqlite
      .prepare('SELECT id FROM inbox_cards WHERE id = ?')
      .get(added.card.id)
    expect(row).toBeUndefined()
  })

  it('saves a bounded draft that stays waiting and refuses an over-cap draft', () => {
    const api = makeApi()
    const added = api.add(cardInput())
    if (added.outcome !== 'added') throw new Error('expected added')
    const refused = api.edit(added.card.id, 'x'.repeat(4001))
    expect(refused.outcome).toBe('refused')
    expect(refused.card?.status).toBe('waiting')
    expect(refused.card?.draft).toBeNull()

    const edited = api.edit(added.card.id, 'My trimmed wording')
    expect(edited.outcome).toBe('edited')
    expect(edited.card?.draft).toBe('My trimmed wording')
    expect(edited.card?.status).toBe('waiting')
    expect(api.list().waiting.map((c) => c.id)).toContain(added.card.id)
  })

  it('snoozes for an hour, hides, and returns on the next read after a restart', () => {
    const api = makeApi()
    const added = api.add(cardInput())
    if (added.outcome !== 'added') throw new Error('expected added')
    expect(api.snooze(added.card.id, 'hour').outcome).toBe('snoozed')
    expect(api.list().waiting).toHaveLength(0)

    clock = new Date(clock.getTime() + 61 * 60_000)
    database.close()
    database = openDatabase(dataDirectory)
    const reopened = makeApi()
    const listed = reopened.list()
    expect(listed.waiting.map((c) => c.id)).toEqual([added.card.id])
    const returned = activityEvents.find((e) => e.action === 'card-snooze-returned')
    expect(returned).toMatchObject({ kind: 'Agent', target: added.card.id, routine: true })
    // A second read does not record a second return.
    reopened.list()
    expect(activityEvents.filter((e) => e.action === 'card-snooze-returned')).toHaveLength(1)
  })

  it('snoozes until tomorrow 08:00 local', () => {
    const api = makeApi()
    clock = new Date(2026, 11, 13, 20, 0, 0, 0)
    const added = api.add(cardInput())
    if (added.outcome !== 'added') throw new Error('expected added')
    const snoozed = api.snooze(added.card.id, 'morning')
    const until = new Date(snoozed.card?.snoozedUntil ?? 0)
    expect([until.getFullYear(), until.getMonth(), until.getDate()]).toEqual([2026, 11, 14])
    expect([until.getHours(), until.getMinutes()]).toEqual([8, 0])
  })

  it('more-info saves the instruction, ends the snooze, stays waiting, and writes no decision', () => {
    const api = makeApi()
    const added = api.add(cardInput())
    if (added.outcome !== 'added') throw new Error('expected added')
    api.snooze(added.card.id, 'hour')
    expect(api.list().waiting).toHaveLength(0)
    const result = api.moreInfo(added.card.id, 'Why this one?')
    expect(result.outcome).toBe('more-info')
    expect(result.card?.status).toBe('waiting')
    expect(result.card?.snoozedUntil).toBeNull()
    expect(result.card?.meta.moreInfoInstruction).toBe('Why this one?')
    expect(api.list().waiting.map((c) => c.id)).toContain(added.card.id)
    expect(feedbackRows()).toHaveLength(0)
  })

  it('beforeAccept refusal leaves the card waiting with no feedback and no effect', () => {
    let afterCalls = 0
    const handlers = new Map([
      [
        'suggestion',
        {
          editable: true,
          beforeAccept: () => ({ ok: false as const, reason: 'Not yet, the source is missing.' }),
          afterAccept: () => {
            afterCalls += 1
          },
        },
      ],
    ])
    const api = makeApi({ handlers })
    const added = api.add(cardInput())
    if (added.outcome !== 'added') throw new Error('expected added')
    const refused = api.accept(added.card.id)
    expect(refused.outcome).toBe('refused')
    expect(refused.reason).toContain('source is missing')
    expect(refused.card?.status).toBe('waiting')
    expect(feedbackRows()).toHaveLength(0)
    expect(afterCalls).toBe(0)
    expect(api.list().waiting.map((c) => c.id)).toContain(added.card.id)

    expect(makeApi().accept(added.card.id).outcome).toBe('decided')
  })

  it('renders an unknown kind through the plain suggestion handler with no special controls', () => {
    const api = makeApi()
    const added = api.add(cardInput({ kind: 'future_kind' }))
    if (added.outcome !== 'added') throw new Error('expected added')
    expect(added.card.editable).toBe(true)
    expect(added.card.primaryHref).toBeNull()
    expect(api.accept(added.card.id).outcome).toBe('decided')
    expect(feedbackRows()[0]?.action).toBe('card.future_kind')
  })

  it('dedupes on the dedupe key without a second card', () => {
    const api = makeApi()
    const first = api.add(cardInput({ dedupeKey: 'same-one' }))
    const second = api.add(cardInput({ dedupeKey: 'same-one' }))
    expect(first.outcome).toBe('added')
    expect(second.outcome).toBe('existing')
    if (first.outcome === 'added' && second.outcome === 'existing') {
      expect(second.card.id).toBe(first.card.id)
    }
    expect(api.list().waiting).toHaveLength(1)
  })
})

describe('notification budget with a fake clock', () => {
  it('notifies at 17:59 and waits at 18:00, then notifies after the day rolls over', () => {
    const api = makeApi()
    clock = new Date(2026, 11, 13, 17, 59, 0, 0)
    const evening = api.add(cardInput())
    if (evening.outcome !== 'added') throw new Error('expected added')
    expect(evening.card.isNew).toBe(true)
    expect(ledgerRows()).toHaveLength(1)

    clock = new Date(2026, 11, 13, 18, 0, 0, 0)
    const night = api.add(cardInput())
    if (night.outcome !== 'added') throw new Error('expected added')
    expect(night.card.isNew).toBe(false)
    expect(ledgerRows()).toHaveLength(1)
    // Queued is not hidden.
    expect(api.list().waiting.map((c) => c.id)).toContain(night.card.id)

    clock = new Date(2026, 11, 14, 9, 0, 0, 0)
    const listed = api.list()
    const rolled = listed.waiting.find((c) => c.id === night.card.id)
    expect(rolled?.isNew).toBe(true)
    expect(ledgerRows().map((r) => r.day)).toEqual(['2026-12-13', '2026-12-14'])
  })

  it('caps at three notices a day; the fourth card stays visible and unmarked', () => {
    const api = makeApi()
    const results = [0, 1, 2, 3].map(() => api.add(cardInput()))
    const cards = results.map((r) => {
      if (r.outcome !== 'added') throw new Error('expected added')
      return r.card
    })
    expect(cards.slice(0, 3).every((c) => c.isNew)).toBe(true)
    expect(cards[3]?.isNew).toBe(false)
    expect(ledgerRows()).toHaveLength(3)
    expect(api.list().waiting).toHaveLength(4)
  })

  it('cap 0 is inbox only: the card arrives, nothing is ever marked New', () => {
    setSetting(database, 'daily_cap', '0')
    const api = makeApi()
    const added = api.add(cardInput())
    if (added.outcome !== 'added') throw new Error('expected added')
    expect(added.card.isNew).toBe(false)
    clock = new Date(2026, 11, 14, 10, 0, 0, 0)
    const listed = api.list()
    expect(listed.waiting.map((c) => c.id)).toEqual([added.card.id])
    expect(listed.waiting[0]?.isNew).toBe(false)
    expect(ledgerRows()).toHaveLength(0)
  })

  it('a batch spends one digest notice for all its cards', () => {
    const api = makeApi()
    const batch = api.addBatch([cardInput(), cardInput(), cardInput()])
    expect(batch).toHaveLength(3)
    expect(batch.every((c) => c.isNew)).toBe(true)
    expect(ledgerRows()).toEqual([{ day: '2026-12-13', card_count: 3, digest: 1 }])
  })

  it('quiet hours end at 08:00: 07:59 still waits, 08:00 is notified on the next read', () => {
    const api = makeApi()
    clock = new Date(2026, 11, 13, 7, 59, 0, 0)
    const added = api.add(cardInput())
    if (added.outcome !== 'added') throw new Error('expected added')
    expect(added.card.isNew).toBe(false)
    expect(added.card.notifiedAt).toBeNull()
    expect(ledgerRows()).toHaveLength(0)

    clock = new Date(2026, 11, 13, 8, 0, 0, 0)
    const listed = api.list()
    const nowNotified = listed.waiting.find((c) => c.id === added.card.id)
    expect(nowNotified?.isNew).toBe(true)
    expect(nowNotified?.notifiedAt).toBe(clock.getTime())
    expect(ledgerRows()).toHaveLength(1)
  })

  it('quiet hours can be turned off in settings', () => {
    setSetting(database, 'quiet_hours', '0')
    const api = makeApi()
    clock = new Date(2026, 11, 13, 21, 0, 0, 0)
    const added = api.add(cardInput())
    if (added.outcome !== 'added') throw new Error('expected added')
    expect(added.card.isNew).toBe(true)
  })

  it('the read does not consume new-since; only acknowledgement after display settles it', () => {
    const api = makeApi()
    const added = api.add(cardInput())
    if (added.outcome !== 'added') throw new Error('expected added')
    const owner = {}
    expect(api.list(owner).newSinceLooked).toMatchObject({ count: 1 })
    const displayed = api.list(owner).newSinceLooked
    expect(displayed).toMatchObject({ count: 1 })
    if (!displayed) throw new Error('Expected a displayed count')
    expect(api.acknowledgeLooked(owner, displayed.receipt)).toBe(true)
    const settled = api.list(owner)
    expect(settled.newSinceLooked).toBeNull()
    expect(settled.waiting[0]?.isNew).toBe(true)
  })
})

describe('when Inbox counts are acknowledged', () => {
  const displayed = (api: InboxCardsApi, owner: object) => {
    const count = api.list(owner).newSinceLooked
    if (!count) throw new Error('Expected an unacknowledged count')
    return count
  }
  const visibleCount = (api: InboxCardsApi) => api.list({}).newSinceLooked?.count ?? 0

  it('discards superseded and repeated receipts without settling newer suggestions', () => {
    const api = makeApi()
    const owner = {}
    api.add(cardInput())
    const discarded = displayed(api, owner)
    const current = displayed(api, owner)
    expect(api.acknowledgeLooked(owner, discarded.receipt)).toBe(false)
    expect(api.acknowledgeLooked(owner, current.receipt)).toBe(true)
    api.add(cardInput({ title: 'Another suggestion' }))
    expect(api.acknowledgeLooked(owner, current.receipt)).toBe(false)
    expect(visibleCount(api)).toBe(1)
  })

  it('retiring a profile session leaves its pending count available', () => {
    const api = makeApi()
    const owner = {}
    api.add(cardInput())
    const shown = displayed(api, owner)
    api.retireLookReceipts()
    api.add(cardInput({ title: 'Another suggestion' }))
    expect(api.acknowledgeLooked(owner, shown.receipt)).toBe(false)
    expect(displayed(api, owner).count).toBe(2)
  })

  it('keeps durable seen state through a real close/reopen but not outstanding receipts', () => {
    const api = makeApi()
    const owner = {}
    api.add(cardInput({ title: 'Seen' }))
    expect(api.acknowledgeLooked(owner, displayed(api, owner).receipt)).toBe(true)
    api.add(cardInput({ title: 'Not yet seen' }))
    const pending = displayed(api, owner)
    database.close()
    database = openDatabase(dataDirectory)
    const reopened = makeApi()
    expect(reopened.acknowledgeLooked(owner, pending.receipt)).toBe(false)
    expect(visibleCount(reopened)).toBe(1)
    expect(reopened.list().waiting).toHaveLength(2)

    const otherDatabase = openDatabase(join(directory, 'other'))
    try {
      const other = createInboxCardsApi(otherDatabase, { now })
      other.add(cardInput({ title: 'Other desk' }))
      expect(other.acknowledgeLooked(owner, pending.receipt)).toBe(false)
      expect(visibleCount(other)).toBe(1)
    } finally {
      otherDatabase.close()
    }
  })

  it('rolls back the displayed count if one write fails and lets the same receipt retry', () => {
    const api = makeApi()
    const owner = {}
    api.add(cardInput({ title: 'First' }))
    clock = new Date(clock.getTime() + 1)
    api.add(cardInput({ title: 'Second' }))
    const shown = displayed(api, owner)
    database.sqlite.exec(`CREATE TEMP TRIGGER receipt_fixture_failure
      BEFORE UPDATE OF seen_in_count ON inbox_cards WHEN OLD.title = 'Second'
      BEGIN SELECT RAISE(ABORT, 'synthetic storage fault'); END;`)
    expect(() => api.acknowledgeLooked(owner, shown.receipt)).toThrow('synthetic storage fault')
    expect(visibleCount(api)).toBe(2)
    database.sqlite.exec('DROP TRIGGER receipt_fixture_failure')
    expect(api.acknowledgeLooked(owner, shown.receipt)).toBe(true)
    expect(visibleCount(api)).toBe(0)
  })

  it('reseeding the same sample at the same time leaves its replacement unacknowledged', () => {
    const api = makeApi()
    const owner = {}
    const [first] = api.addBatch([cardInput({ origin: 'sample' })])
    if (!first) throw new Error('Could not create the card')
    const shown = displayed(api, owner)
    expect(api.deleteByIds([first.id])).toBe(1)
    const [replacement] = api.addBatch([cardInput({ origin: 'sample' })])
    expect(replacement?.id).not.toBe(first.id)
    expect(api.acknowledgeLooked(owner, shown.receipt)).toBe(true)
    expect(visibleCount(api)).toBe(1)
  })

  it('keeps overflow count eligible and never advances past its oldest displayed batch', () => {
    const api = makeApi()
    const owner = {}
    expect(
      api.addBatch(Array.from({ length: INBOX_CARD_NEW_CAP }, () => cardInput())),
    ).toHaveLength(INBOX_CARD_NEW_CAP)
    clock = new Date(clock.getTime() + 1)
    const newest = api.add(cardInput({ title: 'Newest' }))
    if (newest.outcome !== 'added') throw new Error('Could not create the card')
    const shown = displayed(api, owner)
    expect(shown).toMatchObject({ count: INBOX_CARD_NEW_CAP, more: true })
    expect(api.acknowledgeLooked(owner, shown.receipt)).toBe(true)
    expect(displayed(api, owner)).toMatchObject({ count: 1, more: false })
    expect(api.dismiss(newest.card.id).outcome).toBe('decided')
    expect(visibleCount(api)).toBe(0)
  })
})

describe('sample suggestion cards', () => {
  it('seeds three labelled cards and clearing removes exactly them, never real cards', () => {
    const api = makeApi()
    const real = api.add(cardInput({ title: 'A real suggestion' }))
    if (real.outcome !== 'added') throw new Error('expected added')
    const dataSource = {
      get: () => {
        const stored = getSetting(database, DATA_SOURCE_SETTING_KEY)
        return { path: stored ?? dataDirectory, isDefault: stored === null }
      },
    }
    const sample = createSampleDeskApi(database, dataDirectory, dataSource, now, api)
    sample.use()
    const seeded = api.list().waiting.filter((c) => c.origin === 'sample')
    expect(seeded).toHaveLength(3)
    expect(seeded.every((c) => c.title.includes('Sample data'))).toBe(true)

    expect(sample.clear()).toEqual({ cleared: true })
    const remaining = api.list().waiting
    expect(remaining.map((c) => c.id)).toEqual([real.card.id])
  })

  it('seedBatch rolls the recorded ids back with the inserts when recording fails', () => {
    const api = makeApi()
    expect(() =>
      api.seedBatch([cardInput(), cardInput()], (ids) => {
        setSetting(database, 'sample_card_ids', JSON.stringify(ids))
        setSetting(database, 'sample_cards_seeded', '1')
        throw new Error('simulated crash mid-seed')
      }),
    ).toThrow('simulated crash')
    expect(api.list().waiting).toHaveLength(0)
    expect(getSetting(database, 'sample_card_ids')).toBeNull()
    expect(getSetting(database, 'sample_cards_seeded')).toBeNull()
    expect(ledgerRows()).toHaveLength(0)
  })

  it('seedBatch records exactly the inserted ids on success', () => {
    const api = makeApi()
    const recorded: string[] = []
    const seeded = api.seedBatch([cardInput(), cardInput()], (ids) => {
      recorded.push(...ids)
      setSetting(database, 'sample_card_ids', JSON.stringify(ids))
    })
    expect(seeded.map((c) => c.id)).toEqual(recorded)
    expect(JSON.parse(getSetting(database, 'sample_card_ids') ?? '[]')).toEqual(recorded)
  })
})
