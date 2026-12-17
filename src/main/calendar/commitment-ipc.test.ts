// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IpcResult } from '../../shared/ipc-contract'
import type { KeyCommitment } from '../../shared/key-commitment'
import {
  buildActivityCsv,
  createActivityRecorder,
  listActivity,
  listActivityForExport,
} from '../activity/activity-store'
import { addCommitment, type CommitmentsResult } from '../commitment/commitments-store'
import { type DatabaseHandle, openDatabase } from '../database/database'
import {
  handleKeyCommitmentCheckRequest,
  handleKeyCommitmentRequest,
  handleOwnerCommitmentRequest,
} from '../ipc'
import { readCalendarEvents } from './calendar-file'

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
  ownerError: null,
}

describe('handleKeyCommitmentRequest', () => {
  it('answers a trusted sender with the read model, no names or locations in it', async () => {
    const read = vi.fn(async () => readModel)
    const result = await handleKeyCommitmentRequest({
      senderUrl: APP_URL,
      payload: { mode: 'refresh' },
      navigationTargets,
      keyCommitment: { read, toggleCheck: () => true },
    })
    expect(result).toEqual({ ok: true, data: readModel })
    expect(read).toHaveBeenCalledWith('refresh')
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
        payload: { mode: 'yes' },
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

describe('activity recording for owner commitment actions', () => {
  const directories: string[] = []
  const handles: DatabaseHandle[] = []
  afterEach(() => {
    for (const handle of handles.splice(0)) handle.close()
    for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('records id and kind only; the commitment text sentinel never reaches the trail or CSV', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexuus-commitment-activity-'))
    directories.push(dir)
    const db = openDatabase(dir)
    handles.push(db)
    const activity = createActivityRecorder({ database: db })
    const envelope = <T>(result: CommitmentsResult<T>): IpcResult<T> =>
      result.ok ? { ok: true, data: result.data } : { ok: false, error: result.error }
    const sentinel = 'SENTINEL-TEXT-DO-NOT-RECORD'
    const result = handleOwnerCommitmentRequest({
      senderUrl: APP_URL,
      payload: { text: sentinel },
      navigationTargets,
      op: 'add',
      actions: {
        add: (text) => envelope(addCommitment(db, { text, id: ID, now: 1_772_611_200_000 })),
        edit: () => envelope({ ok: false, error: { code: 'COMMITMENT_NOT_FOUND', message: 'x' } }),
        setStatus: () =>
          envelope({ ok: false, error: { code: 'COMMITMENT_NOT_FOUND', message: 'x' } }),
        reopen: () =>
          envelope({ ok: false, error: { code: 'COMMITMENT_NOT_FOUND', message: 'x' } }),
      },
      activity,
    })
    expect(result.ok).toBe(true)

    const listed = listActivity(db.sqlite)
    const row = listed.rows.find((entry) => entry.action === 'commitment-add')
    expect(row).toMatchObject({ kind: 'Decision', target: ID, status: 'ok' })
    expect(JSON.stringify(listed.rows)).not.toContain(sentinel)
    const csv = buildActivityCsv(listActivityForExport(db.sqlite, {}))
    expect(csv).toContain('commitment-add')
    expect(csv).not.toContain(sentinel)

    const checked = await handleKeyCommitmentCheckRequest({
      senderUrl: APP_URL,
      payload: { eventId: 'evt-1', idx: 0, checked: true },
      navigationTargets,
      keyCommitment: { read: async () => readModel, toggleCheck: () => true },
      activity,
    })
    expect(checked.ok).toBe(true)
    const afterCheck = listActivity(db.sqlite)
    expect(afterCheck.rows.find((entry) => entry.action === 'commitment-check')).toMatchObject({
      target: expect.stringMatching(/^calendar:[a-f0-9]{16}$/),
      detailCode: 'idx:0',
      status: 'checked',
    })
    expect(JSON.stringify(afterCheck.rows)).not.toContain(sentinel)
    expect(JSON.stringify(afterCheck.rows)).not.toContain('Budget review')
  })

  it('keeps a synthesized UID for storage but never records its embedded title in Activity', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexuus-calendar-activity-'))
    directories.push(dir)
    const db = openDatabase(dir)
    handles.push(db)
    const activity = createActivityRecorder({ database: db })
    const path = join(dir, 'meeting.json')
    const subject = 'PRIVATE-CALENDAR-SUBJECT'
    const now = Date.UTC(2026, 3, 1, 8)
    writeFileSync(path, JSON.stringify({ events: [{ subject, start: '2026-04-01T09:00:00Z' }] }))
    const [event] = await readCalendarEvents({ path, now })
    if (!event) throw new Error('Missing fixture')
    expect(event.uid).toContain(subject)
    const toggleCheck = vi.fn(() => true)
    for (const checked of [true, false]) {
      const payload = { eventId: event.uid, idx: 1, checked }
      const result = await handleKeyCommitmentCheckRequest({
        senderUrl: APP_URL,
        payload,
        navigationTargets,
        keyCommitment: { read: async () => readModel, toggleCheck },
        activity,
      })
      expect(result.ok).toBe(true)
      expect(toggleCheck).toHaveBeenCalledWith(payload)
    }
    const raw = db.sqlite
      .prepare("SELECT target, detail_code FROM activity_events WHERE action = 'commitment-check'")
      .all()
    expect(raw).toHaveLength(2)
    expect(raw[0]).toEqual({
      target: expect.stringMatching(/^calendar:[a-f0-9]{16}$/),
      detail_code: 'calendar-v1:idx:1',
    })
    expect(raw[0]).toEqual(raw[1])
    const visible = listActivity(db.sqlite)
    expect(visible.rows.map((row) => row.detailCode)).toEqual(['idx:1', 'idx:1'])
    expect(listActivity(db.sqlite, { search: 'calendar-v1:' }).total).toBe(0)
    expect(visible.rows[0]?.target).toBe(visible.rows[1]?.target)
    expect(visible.rows[0]?.target).toMatch(/^calendar:[a-f0-9]{16}$/)
    expect(JSON.stringify(raw)).not.toContain(subject)
    expect(buildActivityCsv(listActivityForExport(db.sqlite, {}))).not.toContain(subject)
  })
})
