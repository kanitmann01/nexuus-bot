// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { InboxCardsData } from '../../shared/inbox-cards'
import { openDatabase } from '../database/database'
import { createInboxCardsApi, type InboxCardsApi } from './inbox-card-service'

const start = new Date(2026, 11, 13, 10).getTime()
const suggestion = (title: string) => ({
  kind: 'suggestion',
  origin: 'fixture',
  title,
  body: 'Synthetic local suggestion.',
  actionLabel: 'Done',
})

function withInbox(run: (scope: ReturnType<typeof fixture>) => void) {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-inbox-look-'))
  try {
    const db = openDatabase(directory)
    try {
      run(fixture(db))
    } finally {
      db.close()
    }
  } finally {
    rmSync(directory, { force: true, recursive: true })
  }
}

function fixture(db: ReturnType<typeof openDatabase>) {
  let now = start
  const api = createInboxCardsApi(db, { now: () => new Date(now) })
  return {
    api,
    elapse: (ms: number) => {
      now += ms
    },
  }
}

type Count = InboxCardsData['newSinceLooked']

function asDisplayed(value: Count | number) {
  if (typeof value === 'number') return value === 0 ? null : { count: value, receipt: null }
  return value
}

function display(api: InboxCardsApi, owner: object) {
  const count = asDisplayed(api.list(owner).newSinceLooked)
  if (count === null) throw new Error('Expected an unacknowledged count')
  return count
}

function acknowledge(api: InboxCardsApi, owner: object, shown: ReturnType<typeof display>) {
  if (shown.receipt) return api.acknowledgeLooked(owner, shown.receipt)
  const beforeReceipts: { acknowledgeLooked?: () => void } = Object(api)
  beforeReceipts.acknowledgeLooked?.()
  return true
}

const visibleCount = (api: InboxCardsApi): number =>
  asDisplayed(api.list({}).newSinceLooked)?.count ?? 0

it('discarding two reads does not consume a count', () => {
  withInbox(({ api }) => {
    api.add(suggestion('A'))
    expect(visibleCount(api)).toBe(1)
    expect(visibleCount(api)).toBe(1)
  })
})
const otherSteps = ['arrive', 'read later', 'ack later'] as const

for (const gap of [0, 100]) {
  for (const sameWindow of [true, false]) {
    for (const position of [0, 1, 2, 3]) {
      const steps = [
        ...otherSteps.slice(0, position),
        'ack first' as const,
        ...otherSteps.slice(position),
      ]
      it(`${sameWindow ? 'same' : 'other'} window / ${gap} ms: ${steps.join(' → ')}`, () => {
        withInbox(({ api, elapse }) => {
          const first = {}
          const second = sameWindow ? first : {}
          api.add(suggestion('A'))
          const shown = display(api, first)
          expect(shown.count).toBe(1)
          let later: ReturnType<typeof display> | undefined
          let arrived = false
          let seenA = false
          let seenB = false

          for (const step of steps) {
            if (step === 'arrive') {
              elapse(gap)
              api.add(suggestion('B'))
              arrived = true
            } else if (step === 'read later') {
              later = display(api, second)
              expect(later.count).toBe(seenA ? 1 : 2)
            } else if (step === 'ack first') {
              const stillOwned = !sameWindow || !later
              expect(acknowledge(api, first, shown)).toBe(stillOwned)
              if (stillOwned) {
                seenA = true
                if (shown.receipt) expect(acknowledge(api, first, shown)).toBe(false)
              }
            } else {
              if (!later) throw new Error('No receipt for the later display')
              expect(acknowledge(api, second, later)).toBe(true)
              if (later.receipt) expect(acknowledge(api, second, later)).toBe(false)
              seenA = seenB = true
            }
            expect(visibleCount(api)).toBe(Number(!seenA) + Number(arrived && !seenB))
          }
        })
      })
    }
  }
}
