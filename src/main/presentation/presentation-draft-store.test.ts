// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '../../shared/ipc-channels'
import type { IpcResult } from '../../shared/ipc-contract'
import type { PresentationWording } from '../../shared/presentation'
import { openDatabase } from '../database/database'
import { getSetting, setSetting } from '../database/settings-repository'
import { listSettingEntries } from '../settings/settings-store'
import { createPresentationDraftStore } from './presentation-draft-store'
import { registerPresentationIpc } from './presentation-ipc'
import type { PresentationService } from './presentation-service'

const KEY = 'presentation_saved_draft'
const wording: PresentationWording = {
  title: '  Synthetic product briefing ',
  audience: 'Product team',
  purpose: 'decision',
  context: 'Framing written by the owner.',
}

function data<T>(result: IpcResult<T>): T {
  if (!result.ok) throw Error(result.error.code)
  return result.data
}

it('stores one versioned wording-only draft across restart, isolated by profile', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-saved-briefing-'))
  const profile = join(directory, 'first')
  const other = join(directory, 'second')
  let db = openDatabase(profile)
  try {
    const store = createPresentationDraftStore(db)
    expect(store.get()).toEqual({ ok: true, data: null })
    const saved = data(store.save({ expectedRevision: null, wording }))
    const normalized = { ...wording, title: wording.title.trim() }
    expect(saved).toEqual({ version: 1, revision: expect.any(String), wording: normalized })
    expect(JSON.parse(getSetting(db, KEY) ?? 'null')).toEqual(saved)
    expect(listSettingEntries(db)).not.toContainEqual(expect.objectContaining({ key: KEY }))
    expect(db.sqlite.prepare('SELECT count(*) AS n FROM activity_events').get()).toEqual({ n: 0 })
    db.close()
    db = openDatabase(profile)
    const resumed = createPresentationDraftStore(db)
    expect(data(resumed.get())).toEqual(saved)
    const second = openDatabase(other)
    try {
      const separate = createPresentationDraftStore(second)
      expect(data(separate.get())).toBeNull()
      const partial = { title: 'Other draft', audience: '', purpose: 'status' as const }
      expect(data(separate.save({ expectedRevision: null, wording: partial })).wording).toEqual(
        partial,
      )
      expect(data(resumed.get())).toEqual(saved)
      expect(resumed.discard({ expectedRevision: saved.revision })).toEqual({
        ok: true,
        data: { discarded: true },
      })
      expect(data(separate.get())?.wording).toEqual(partial)
    } finally {
      second.close()
    }
    db.close()
    db = openDatabase(profile)
    expect(data(createPresentationDraftStore(db).get())).toBeNull()
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('does not overwrite the last good draft after invalid input, a stale revision, or a failed write', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-saved-briefing-failure-'))
  const db = openDatabase(directory)
  try {
    const store = createPresentationDraftStore(db)
    const first = data(store.save({ expectedRevision: null, wording }))
    const rejected = { ...wording, evidenceIds: [randomUUID()], approvalId: randomUUID() }
    expect(store.save({ expectedRevision: first.revision, wording: rejected })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_PAYLOAD' },
    })
    const next = data(
      store.save({
        expectedRevision: first.revision,
        wording: { ...wording, title: 'Second revision' },
      }),
    )
    expect(next.revision).not.toBe(first.revision)
    for (const result of [
      store.save({ expectedRevision: first.revision, wording }),
      store.save({ expectedRevision: null, wording }),
      store.discard({ expectedRevision: first.revision }),
    ]) {
      expect(result).toMatchObject({ ok: false, error: { code: 'PRESENTATION_DRAFT_CHANGED' } })
    }
    db.sqlite.exec(`
      CREATE TRIGGER block_fixture_replacement BEFORE UPDATE ON meta
      WHEN OLD.key = 'presentation_saved_draft'
      BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;
    `)
    expect(store.save({ expectedRevision: next.revision, wording })).toMatchObject({
      ok: false,
      error: { code: 'PRESENTATION_DRAFT_UNAVAILABLE' },
    })
    expect(data(store.get())).toEqual(next)
    expect(db.sqlite.prepare('SELECT count(*) AS n FROM meta WHERE key = ?').get(KEY)).toEqual({
      n: 1,
    })
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it.each([
  'not-json',
  JSON.stringify({ version: 2, revision: randomUUID(), wording }),
  'a'.repeat(5000),
])('leaves unreadable data alone rather than replacing it', (raw) => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-saved-briefing-unknown-'))
  const db = openDatabase(directory)
  try {
    const store = createPresentationDraftStore(db)
    setSetting(db, KEY, raw)
    for (const result of [store.get(), store.save({ expectedRevision: null, wording })])
      expect(result).toMatchObject({ ok: false, error: { code: 'PRESENTATION_DRAFT_UNAVAILABLE' } })
    expect(getSetting(db, KEY)).toBe(raw)
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('allows only the owning frame and rejects non-wording data before durable draft actions', async () => {
  const handle = vi.fn()
  const get = vi.fn(() => ({ ok: true as const, data: null }))
  const save = vi.fn()
  const discard = vi.fn()
  const url = 'file:///desk/index.html'
  const mainFrame = { url }
  const owner = { id: 8, mainFrame, isDestroyed: () => false } as unknown as WebContents
  const event = (change: object = {}) =>
    ({ sender: owner, senderFrame: mainFrame, ...change }) as unknown as IpcMainInvokeEvent
  registerPresentationIpc({
    ipcMain: { handle },
    navigationTargets: { appFileUrl: url, devServerUrl: undefined },
    getOwner: () => owner,
    service: {} as PresentationService,
    drafts: { get, save, discard },
  })
  const invoke = (channel: string, sender: IpcMainInvokeEvent, payload: object) =>
    handle.mock.calls.find(([key]) => key === channel)?.[1](sender, payload)
  await expect(
    invoke(IPC_CHANNELS.presentationDraftGet, event({ senderFrame: { url } }), {}),
  ).resolves.toMatchObject({
    ok: false,
    error: { code: 'UNTRUSTED_SENDER' },
  })
  for (const field of [
    'sourcePath',
    'outputPath',
    'reviewed',
    'evidenceIds',
    'credentials',
    'activity',
  ]) {
    await expect(
      invoke(IPC_CHANNELS.presentationDraftSave, event(), {
        expectedRevision: null,
        wording: { ...wording, [field]: 'private' },
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })
  }
  await expect(
    invoke(IPC_CHANNELS.presentationDraftDiscard, event({ sender: {} }), {
      expectedRevision: randomUUID(),
    }),
  ).resolves.toMatchObject({ ok: false, error: { code: 'UNTRUSTED_SENDER' } })
  expect(save).not.toHaveBeenCalled()
  expect(discard).not.toHaveBeenCalled()
  expect(get).not.toHaveBeenCalled()
  await expect(invoke(IPC_CHANNELS.presentationDraftGet, event(), {})).resolves.toEqual({
    ok: true,
    data: null,
  })
  expect(get).toHaveBeenCalledOnce()
})
