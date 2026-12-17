// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import {
  type FollowThroughRequest,
  type FollowThroughView,
  followThroughRequest,
} from '../../shared/follow-through'
import { clearCalendarPath, setCalendarPath } from '../calendar/calendar-store'
import { openDatabase } from '../database/database'
import { getSetting } from '../database/settings-repository'
import { readReviewCalendar } from './follow-through-calendar'
import { registerFollowThrough } from './follow-through-ipc'
import { createFollowThroughService } from './follow-through-service'

const now = Date.parse('2032-06-02T10:00:00Z')
const hour = 3_600_000
const times = [now + 2 * hour, now + 4 * hour, now + 6 * hour] as const
// Fixed before training, and not admitted to the learned profile until after restart.
const heldOut = { confirmation: 'Verify delivery intake owner', dueAt: times[2] + hour }
const timed = (at: number) => new Date(at).toISOString().replace(/[-:]|\.000/gu, '')
const reviewEvent = (at: number, uid: string, title: string) =>
  [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTART:${timed(at)}`,
    `DTEND:${timed(at + hour)}`,
    `SUMMARY:${title}`,
    'END:VEVENT',
  ].join('\r\n')
const ics = (...events: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR'].join('\r\n')
const events = times.map((at, index) =>
  reviewEvent(at, `fictional-review-${index}`, `Project checkpoint ${index + 1}`),
)
const required = <T>(value: T | undefined): T => {
  if (value === undefined) throw Error('Fixture value absent')
  return value
}
type Change = Exclude<FollowThroughRequest, { kind: 'read' }>
type WithoutScope<T> = T extends Change ? Omit<T, 'mode' | 'revision'> : never

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'nexuus-follow-through-'))
  const path = join(home, 'synthetic-calendar.ics')
  let database = openDatabase(home)
  let clock = now
  let delay: (() => Promise<void>) | undefined
  const readCalendar = vi.fn(async (at: number) => {
    if (delay) {
      const captured = delay
      delay = undefined
      await captured()
    }
    return readReviewCalendar(database, at)
  })
  const refs = () => createFollowThroughService({ database, clock: () => clock, readCalendar })
  let service = refs()
  let view: FollowThroughView
  writeFileSync(path, ics(...events))
  setCalendarPath(database, path)
  const run = async (request: FollowThroughRequest) => {
    const result = await service.run(request)
    if (!result.ok) throw Error(`${result.error.code}: ${result.error.message}`)
    view = result.data.view
    return view
  }
  const read = () => run({ kind: 'read', mode: 'personal' })
  const input = (command: WithoutScope<Change>) =>
    ({
      ...command,
      revision: view.revision,
      mode: 'personal',
    }) as FollowThroughRequest
  return {
    get database() {
      return database
    },
    get view() {
      return view
    },
    get service() {
      return service
    },
    setTime: (at: number) => {
      clock = at
    },
    pauseNextRead: (hold: Promise<void>) => {
      delay = () => hold
    },
    path,
    read,
    run,
    input,
    readCalendar,
    change: (command: WithoutScope<Change>) => run(input(command)),
    persisted: () => JSON.parse(getSetting(database, 'follow_through_v2_personal') ?? 'null'),
    restart() {
      database.close()
      database = openDatabase(home)
      service = refs()
    },
    close() {
      database.close()
      rmSync(home, { recursive: true, force: true })
    },
  }
}
type Fixture = ReturnType<typeof fixture>

async function project(f: Fixture) {
  await f.read()
  await f.change({ kind: 'add-project', name: 'Exact project' })
  return required(f.view.projects[0]).id
}
const link = async (f: Fixture, projectId: string, index: 0 | 1 | 2) => {
  await f.change({
    kind: 'link-review',
    projectId,
    occurrence: required(f.view.choices.find(({ startsAt }) => startsAt === times[index])).id,
  })
}
async function add(f: Fixture, projectId: string, confirmation: string, dueAt: number) {
  await f.change({ kind: 'add-item', projectId, confirmation, dueAt })
  return required(f.view.items.at(-1)).id
}

async function train(f: Fixture, includeSameReviewControl = false) {
  const id = await project(f)
  await link(f, id, 0)
  const a = await add(f, id, 'First real confirmation', times[2] + hour)
  await f.change({ kind: 'wait-for-review', itemId: a })
  expect(f.view.items.find(({ id }) => id === a)).toMatchObject({
    handling: 'deferred',
    decision: { state: 'wait', basis: 'owner', until: times[0] },
  })
  const prior = f.persisted()
  await f.change({ kind: 'wait-for-review', itemId: a })
  expect(f.persisted()).toEqual(prior)
  if (includeSameReviewControl) {
    await add(f, id, 'Different item, same review', times[2] + hour)
    const secondSameReview = required(f.view.items.at(-1)).id
    await f.change({ kind: 'wait-for-review', itemId: secondSameReview })
    expect(f.view.projects[0]?.learning).toEqual({ status: 'observing', items: 2, reviews: 1 })
  }
  await link(f, id, 1)
  const c = await add(f, id, 'Second review case', times[2] + hour)
  await f.change({ kind: 'wait-for-review', itemId: c })
  expect(f.view.projects[0]?.learning).toEqual({
    status: 'learned',
    items: includeSameReviewControl ? 3 : 2,
    reviews: 2,
  })
  expect(f.view.items.find(({ id }) => id === a)?.decision).toMatchObject({
    state: 'wait',
    basis: 'owner',
    until: times[0],
  })
  return id
}

it('learns from distinct ordinary waits across distinct reviews; exact held-out B changes after restart and returns after Undo', async () => {
  const fresh = fixture()
  const learned = fixture()
  try {
    const control = await project(fresh)
    await link(fresh, control, 2)
    await add(fresh, control, heldOut.confirmation, heldOut.dueAt)
    const baseline = required(fresh.view.items[0])
    expect(baseline.decision).toEqual({ state: 'act', reason: 'no-rule' })
    const scope = await train(learned)
    expect(
      learned.view.items.some(({ confirmation }) => confirmation === heldOut.confirmation),
    ).toBe(false)
    learned.restart()
    await learned.read()
    await link(learned, scope, 2)
    const b = await add(learned, scope, heldOut.confirmation, heldOut.dueAt)
    const counterfactual = () => required(learned.view.items.find(({ id }) => id === b))
    expect(counterfactual()).toMatchObject({
      ...heldOut,
      handling: 'open',
      decision: { state: 'wait', basis: 'learned', until: times[2] },
    })
    const actionOnSuggestion = await add(
      learned,
      scope,
      'Accept only the suggested action',
      times[2] + hour,
    )
    await learned.change({ kind: 'wait-for-review', itemId: actionOnSuggestion })
    expect(learned.view.projects[0]?.learning).toEqual({ status: 'learned', items: 2, reviews: 2 })
    for (const [confirmation, dueAt] of [
      ['Before review', times[2] - 1],
      ['At review', times[2]],
    ] as const) {
      await add(learned, scope, confirmation, dueAt)
      expect(learned.view.items.at(-1)?.decision).toEqual({ state: 'act', reason: 'due-first' })
    }
    await learned.change({ kind: 'add-project', name: 'Other scope' })
    await add(learned, required(learned.view.projects[1]).id, 'Another project', heldOut.dueAt)
    expect(learned.view.items.at(-1)?.decision).toEqual(baseline.decision)
    const stored = learned.persisted()
    expect(stored.observations).toHaveLength(2)
    for (const signal of stored.observations)
      expect(Object.keys(signal).sort()).toEqual([
        'at',
        'choice',
        'itemId',
        'reviewIdentity',
        'reviewTime',
      ])
    await learned.change({ kind: 'undo-learning', projectId: scope })
    learned.restart()
    await learned.read()
    expect(counterfactual()).toMatchObject({
      ...heldOut,
      id: b,
      handling: 'open',
      decision: baseline.decision,
    })
    expect(learned.persisted().observations).toEqual([])
    expect(learned.persisted().items).toEqual(stored.items)
    expect(learned.database.sqlite.prepare('SELECT COUNT(*) FROM model_calls').pluck().get()).toBe(
      0,
    )
  } finally {
    fresh.close()
    learned.close()
  }
})

it('names a due-before or equal linked review before any learning is collected', async () => {
  const f = fixture()
  try {
    const id = await project(f)
    await link(f, id, 0)
    for (const [confirmation, dueAt] of [
      ['Deadline before this review', times[0] - 60_000],
      ['Deadline at this review', times[0]],
    ] as const) {
      await add(f, id, confirmation, dueAt)
      expect(f.view.items.at(-1)).toMatchObject({
        canWait: false,
        decision: { state: 'act', reason: 'due-first' },
      })
    }
    await add(f, id, 'Deadline after this review', times[0] + 60_000)
    expect(f.view.items.at(-1)).toMatchObject({
      canWait: true,
      decision: { state: 'act', reason: 'no-rule' },
    })
    expect(f.view.projects[0]?.learning).toEqual({ status: 'observing', items: 0, reviews: 0 })
    expect(f.persisted().observations).toEqual([])
  } finally {
    f.close()
  }
})

it('an owner-deferred item does not transfer to a replacement project review', async () => {
  const f = fixture()
  try {
    const scope = await project(f)
    await link(f, scope, 0)
    const id = await add(f, scope, 'Waiting for the first review', heldOut.dueAt)
    await f.change({ kind: 'wait-for-review', itemId: id })
    await link(f, scope, 1)
    expect(f.view.items[0]?.decision).toEqual({ state: 'wait', basis: 'owner', until: times[0] })
    writeFileSync(f.path, ics(required(events[1]), required(events[2])))
    await f.read()
    expect(f.view.projects[0]?.review).toMatchObject({
      status: 'current',
      occurrence: { startsAt: times[1] },
    })
    expect(f.view.items[0]).toMatchObject({
      id,
      handling: 'deferred',
      review: { status: 'changed' },
      decision: { state: 'review', reason: 'changed' },
    })
    expect(f.persisted().items[0].handling.review.startsAt).toBe(times[0])
  } finally {
    f.close()
  }
})

it('one raw meeting moved after reconnect can supply two work choices but only one review signal', async () => {
  const f = fixture()
  const separate = fixture()
  try {
    const makeFirstChoice = async (desk: Fixture) => {
      const id = await project(desk)
      await link(desk, id, 0)
      const itemId = await add(desk, id, 'First timing case', heldOut.dueAt)
      await desk.change({ kind: 'wait-for-review', itemId })
      return id
    }
    const scope = await makeFirstChoice(f)
    await makeFirstChoice(separate)
    const first = f.persisted().observations[0]
    const anotherProfile = separate.persisted().observations[0]
    expect(first.reviewIdentity).not.toEqual(anotherProfile.reviewIdentity)
    expect(first.reviewTime).not.toEqual(anotherProfile.reviewTime)
    expect(JSON.stringify(f.view)).not.toContain('fictional-review-0')
    expect(JSON.stringify(f.view)).not.toContain(first.reviewIdentity)

    clearCalendarPath(f.database)
    writeFileSync(f.path, ics(reviewEvent(times[1], 'fictional-review-0', 'Moved review')))
    setCalendarPath(f.database, f.path)
    await f.read()
    await link(f, scope, 1)
    const next = await add(f, scope, 'Different item, same physical meeting', heldOut.dueAt)
    await f.change({ kind: 'wait-for-review', itemId: next })
    const moved = f.persisted().observations[1]
    expect(moved.reviewIdentity).toEqual(first.reviewIdentity)
    expect(moved.reviewTime).not.toEqual(first.reviewTime)
    expect(f.view.projects[0]?.learning).toEqual({ status: 'observing', items: 2, reviews: 1 })
    await add(f, scope, heldOut.confirmation, heldOut.dueAt)
    expect(f.view.items.at(-1)?.decision).toEqual({ state: 'act', reason: 'no-rule' })
  } finally {
    f.close()
    separate.close()
  }
})

it('a contrary Draft now always gives the editable local draft and suspends only eligible learning', async () => {
  const f = fixture()
  try {
    const id = await train(f, true)
    await link(f, id, 2)
    const b = await add(f, id, heldOut.confirmation, heldOut.dueAt)
    await f.change({ kind: 'draft-now', itemId: b })
    expect(f.view.items.at(-1)).toMatchObject({
      handling: 'drafted',
      decision: { state: 'act', reason: 'owner-draft' },
    })
    expect(f.view.projects[0]?.learning.status).toBe('mixed')
    await add(f, id, 'Later eligible confirmation', heldOut.dueAt)
    expect(f.view.items.at(-1)?.decision.state).toBe('act')
    await f.change({ kind: 'set-learning', enabled: false })
    expect(f.view.projects[0]?.learning.status).toBe('off')
    expect(f.persisted().observations).toEqual([])
    const offline = await add(f, id, 'Wait while learning is off', heldOut.dueAt)
    await f.change({ kind: 'wait-for-review', itemId: offline })
    expect(f.view.items.at(-1)).toMatchObject({ decision: { state: 'wait', basis: 'owner' } })
    expect(f.persisted().observations).toEqual([])
    await f.change({ kind: 'set-learning', enabled: true })
    f.restart()
    await f.read()
    expect(f.view.projects[0]?.learning).toEqual({ status: 'observing', items: 0, reviews: 0 })
    expect(f.view.items.find(({ id }) => id === b)?.handling).toBe('drafted')
  } finally {
    f.close()
  }
})

it('actual stale, ambiguous, changed, past or disconnected source never recommends Wait', async () => {
  const f = fixture()
  try {
    const id = await train(f)
    await link(f, id, 2)
    const b = await add(f, id, heldOut.confirmation, heldOut.dueAt)
    expect(f.view.items.at(-1)?.decision.state).toBe('wait')
    for (const file of [
      ics(reviewEvent(times[2] + hour, 'fictional-review-2', 'Project checkpoint 3')),
      ics(reviewEvent(times[2], 'fictional-review-2', 'Changed subject')),
      ics(required(events[2]), required(events[2])),
      ics(required(events[2])).replace('END:VCALENDAR', ''),
      ics(required(events[2]), reviewEvent(times[2] + 2000, 'a-lookalike', 'Project checkpoint 3')),
    ]) {
      writeFileSync(f.path, file)
      await f.read()
      expect(f.view.items.at(-1)?.decision.state).toBe('review')
      expect(await f.service.run(f.input({ kind: 'wait-for-review', itemId: b }))).toMatchObject({
        ok: false,
        error: { code: 'FOLLOW_THROUGH_CALENDAR' },
      })
    }
    writeFileSync(
      f.path,
      JSON.stringify({
        generatedAt: new Date(now - 7 * hour).toISOString(),
        events: [
          {
            id: 'fictional-review-2',
            subject: 'Project checkpoint 3',
            start: new Date(times[2]).toISOString(),
          },
        ],
      }),
    )
    await f.read()
    expect(f.view.items.at(-1)?.decision).toEqual({ state: 'review', reason: 'stale' })
    clearCalendarPath(f.database)
    await f.read()
    expect(f.view.items.at(-1)?.decision).toEqual({ state: 'review', reason: 'missing' })
    writeFileSync(f.path, ics(...events))
    setCalendarPath(f.database, f.path)
    await f.read()
    expect(f.view.items.at(-1)?.decision).toEqual({ state: 'review', reason: 'changed' })
    f.setTime(times[2])
    await f.read()
    expect(f.view.items.at(-1)?.decision).toEqual({ state: 'review', reason: 'past' })
    f.setTime(heldOut.dueAt)
    await f.read()
    expect(f.view.items.at(-1)?.decision).toEqual({ state: 'act', reason: 'due-now' })
  } finally {
    f.close()
  }
})

it('Forget and lock/unlock cannot admit an observation that started earlier', async () => {
  const f = fixture()
  try {
    const id = await project(f)
    await link(f, id, 0)
    const a = await add(f, id, 'Pending owner decision', heldOut.dueAt)
    let release = () => {}
    f.pauseNextRead(
      new Promise<void>((done) => {
        release = done
      }),
    )
    const old = f.input({ kind: 'wait-for-review', itemId: a })
    const observing = f.service.run(old)
    await f.change({ kind: 'forget-learning' })
    release()
    expect(await observing).toMatchObject({ ok: false, error: { code: 'FOLLOW_THROUGH_CHANGED' } })
    expect(await f.service.run(old)).toMatchObject({
      ok: false,
      error: { code: 'FOLLOW_THROUGH_CHANGED' },
    })
    expect(f.persisted().observations).toEqual([])
    expect(f.persisted().items[0].handling).toEqual({ kind: 'open' })

    await f.read()
    f.pauseNextRead(
      new Promise<void>((done) => {
        release = done
      }),
    )
    const startedBeforeLock = f.service.run(f.input({ kind: 'wait-for-review', itemId: a }))
    f.service.retire('LOCKED')
    release() // An unlock makes the owning frame eligible again, not the old request.
    expect(await startedBeforeLock).toEqual({
      ok: false,
      error: { code: 'LOCKED', message: 'Unlock and reopen Follow-through to continue.' },
    })
    expect(f.persisted().observations).toEqual([])
    expect(f.persisted().items[0].handling).toEqual({ kind: 'open' })
    await f.change({ kind: 'wait-for-review', itemId: a })
    expect(f.persisted().observations).toHaveLength(1)
  } finally {
    f.close()
  }
})

it('only the unlocked owning Desk document can read counts or act; the old manual rule API is gone', () => {
  const handle = vi.fn()
  const run = vi.fn()
  const entry = vi.fn()
  const mainFrame = { url: 'file:///nexuus/renderer/index.html' }
  const owner = { id: 7, mainFrame, isDestroyed: () => false } as unknown as WebContents
  let unlocked = false
  registerFollowThrough({
    ipcMain: { handle },
    navigationTargets: { appFileUrl: mainFrame.url, devServerUrl: undefined },
    getOwner: () => owner,
    isUnlocked: () => unlocked,
    service: { retire: vi.fn(), run, entry },
  })
  const invoke = required(handle.mock.calls[0]?.[1])
  const summary = required(handle.mock.calls[1]?.[1])
  const event = (frame: unknown) => ({ sender: owner, senderFrame: frame }) as IpcMainInvokeEvent
  const request = { kind: 'read', mode: 'personal' }
  expect(invoke(event(mainFrame), request)).toMatchObject({ ok: false, error: { code: 'LOCKED' } })
  expect(summary(event(mainFrame))).toMatchObject({ ok: false, error: { code: 'LOCKED' } })
  unlocked = true
  expect(invoke(event({ ...mainFrame }), request)).toMatchObject({
    ok: false,
    error: { code: 'UNTRUSTED_SENDER' },
  })
  expect(summary(event(mainFrame), { names: true })).toMatchObject({
    ok: false,
    error: { code: 'INVALID_PAYLOAD' },
  })
  expect(run).not.toHaveBeenCalled()
  expect(entry).not.toHaveBeenCalled()
  expect(
    followThroughRequest.safeParse({ kind: 'preview-correction', mode: 'personal' }).success,
  ).toBe(false)
  expect(followThroughRequest.safeParse({ kind: 'save-rule', mode: 'personal' }).success).toBe(
    false,
  )
  invoke(event(mainFrame), request)
  summary(event(mainFrame))
  expect(run).toHaveBeenCalledExactlyOnceWith(request, expect.any(Function))
  expect(entry).toHaveBeenCalledOnce()
})

it('separates explicit sample state and the count-only entry from real profile work', async () => {
  const f = fixture()
  try {
    expect(f.service.entry()).toEqual({
      ok: true,
      data: { hasPersonalProjects: false, openConfirmations: 0, hasSample: false },
    })
    expect(f.readCalendar).not.toHaveBeenCalled()
    expect(getSetting(f.database, 'follow_through_v2_sample')).toBeNull()
    const id = await project(f)
    const before = f.persisted()
    f.readCalendar.mockClear()
    const sample = await f.run({ mode: 'sample', kind: 'start-sample', revision: null })
    expect(sample.projects.some(({ id: known }) => known === id)).toBe(false)
    expect(sample.choices.every(({ sample: fictional }) => fictional)).toBe(true)
    expect(f.service.entry()).toEqual({
      ok: true,
      data: { hasPersonalProjects: true, openConfirmations: 0, hasSample: true },
    })
    expect(f.persisted()).toEqual(before)
    expect(f.readCalendar).not.toHaveBeenCalled()
  } finally {
    f.close()
  }
})

it('the fictional sample has an untouched late confirmation for the same-project learning comparison', async () => {
  const f = fixture()
  const change = (command: WithoutScope<Change>) =>
    f.run({ ...command, mode: 'sample', revision: f.view.revision } as FollowThroughRequest)
  try {
    const seeded = await f.run({ kind: 'start-sample', mode: 'sample', revision: null })
    const aurora = required(seeded.projects[0])
    const sampleItem = (text: string) =>
      required(seeded.items.find(({ confirmation }) => confirmation === text))
    const held = sampleItem('Confirm who will send the rollout update')
    const early = sampleItem('Confirm the rehearsal time')
    const other = sampleItem('Confirm the support handoff owner')
    const current = (id: string) => required(f.view.items.find((item) => item.id === id))
    const linkReview = (index: number) =>
      change({
        kind: 'link-review',
        projectId: aurora.id,
        occurrence: required(seeded.choices[index]).id,
      })
    const lastReview = required(seeded.choices[2])

    await linkReview(2)
    expect(current(held.id)).toMatchObject({
      handling: 'open',
      canWait: true,
      decision: { state: 'act', reason: 'no-rule' },
    })
    for (const [index, text] of [
      [0, 'Confirm who will own the rollout checklist'],
      [1, 'Confirm coverage for launch day'],
    ] as const) {
      await linkReview(index)
      await change({ kind: 'wait-for-review', itemId: sampleItem(text).id })
    }

    // The clock did not advance: practice uses two genuinely separate future reviews.
    await linkReview(2)
    expect(current(held.id)).toMatchObject({
      handling: 'open',
      decision: { state: 'wait', basis: 'learned', until: lastReview.startsAt },
    })
    expect(current(early.id).decision).toEqual({ state: 'act', reason: 'due-first' })
    expect(current(other.id).decision).toEqual({ state: 'act', reason: 'no-rule' })

    await change({ kind: 'undo-learning', projectId: aurora.id })
    expect(current(held.id)).toMatchObject({
      handling: 'open',
      decision: { state: 'act', reason: 'no-rule' },
    })
    expect(current(sampleItem('Confirm who will own the rollout checklist').id).decision).toEqual({
      state: 'wait',
      basis: 'owner',
      until: required(seeded.choices[0]).startsAt,
    })
    expect(f.readCalendar).not.toHaveBeenCalled()
    expect(f.persisted()).toBeNull()
  } finally {
    f.close()
  }
})
