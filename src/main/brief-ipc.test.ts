// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import Database from 'better-sqlite3'
import type { IpcMain } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Brief, briefSchema } from '../shared/brief'
import type { AppInfo } from '../shared/ipc-contract'
import { IPC_CHANNELS } from '../shared/ipc-contract'
import { captureInbox, captureWorkbook, composeBrief } from './brief/compose-brief'
import { createDataSourceApi } from './data-source'
import { type DatabaseHandle, openDatabase } from './database/database'
import { listInboxItems, seedInboxIfEmpty } from './database/inbox-repository'
import { guardIpcHandlerAsync, handleBriefRequest, registerIpcHandlers } from './ipc'
import type { ModelClient } from './model/model-client'
import type { SecretStore } from './secrets/secrets'
import type { NavigationTargets } from './security'
import { readWorkbookDelta } from './workbook/workbook-delta-service'

/*
 * Assumptions beyond the interface spec (pinned here):
 *  - `IpcHandlerOptions.readBrief` takes no arguments, so the renderer can never
 *    supply `now` or a path.
 *  - The request payload is `{}` (strict, undefined is rejected as well); anything
 *    else is INVALID_PAYLOAD with the standard message.
 *  - An unexpected throw from `readBrief` becomes INTERNAL with the generic message.
 */

const appFileUrl = pathToFileURL('C:/app/out/renderer/index.html').toString()
const devServerUrl = 'http://localhost:5173'
const navigationTargets: NavigationTargets = { appFileUrl, devServerUrl }
const appInfo: AppInfo = {
  version: '1.2.3',
  electron: '45.6.1',
  chrome: '140.0.0.0',
  node: '24.0.0',
  platform: 'win32',
}

const T0 = Date.UTC(2026, 2, 3, 8, 0, 0)
const HOUR_MS = 3_600_000

const sampleBrief: Brief = {
  generatedAt: T0,
  workbook: { status: 'no-baseline' },
  inbox: {
    unreadCount: 2,
    items: [{ id: 'welcome', title: 'Welcome to Nexuus', source: 'Nexuus', receivedAt: T0 }],
  },
}

const request = (overrides: {
  senderUrl?: string | null
  payload?: unknown
  readBrief?: () => Brief
}): ReturnType<typeof handleBriefRequest> =>
  handleBriefRequest({
    senderUrl: overrides.senderUrl === undefined ? appFileUrl : overrides.senderUrl,
    payload: overrides.payload === undefined ? {} : overrides.payload,
    navigationTargets,
    readBrief: overrides.readBrief ?? (() => sampleBrief),
  })

describe('handleBriefRequest', () => {
  it('returns the brief for the trusted app file sender', async () => {
    expect(await request({})).toEqual({ ok: true, data: sampleBrief })
  })

  it('returns the brief for a page on the dev server origin', async () => {
    expect(await request({ senderUrl: `${devServerUrl}/src/index.html` })).toEqual({
      ok: true,
      data: sampleBrief,
    })
  })

  it('calls readBrief once and without arguments', async () => {
    const readBrief = vi.fn(() => sampleBrief)

    await request({ readBrief })

    expect(readBrief).toHaveBeenCalledTimes(1)
    expect(readBrief.mock.calls[0]).toEqual([])
  })

  it('rejects a foreign sender before looking at the payload or reading anything', async () => {
    const readBrief = vi.fn(() => sampleBrief)
    const expected = { ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } }

    expect(
      await request({ senderUrl: 'https://evil.example/', payload: { injected: true }, readBrief }),
    ).toEqual(expected)
    expect(await request({ senderUrl: 'https://evil.example/', readBrief })).toEqual(expected)
    expect(await request({ senderUrl: null, readBrief })).toEqual(expected)
    expect(await request({ senderUrl: '', readBrief })).toEqual(expected)
    expect(readBrief).not.toHaveBeenCalled()
  })

  it.each([
    ['an extra key', { now: 1 }],
    ['a path', { path: '/etc' }],
    ['a string', 'now'],
    ['a number', 42],
    ['an array', []],
    ['null', null],
  ])('rejects a non-empty request (%s) before reading anything', async (_name, payload) => {
    const readBrief = vi.fn(() => sampleBrief)

    expect(await request({ payload, readBrief })).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })
    expect(readBrief).not.toHaveBeenCalled()
  })

  it('rejects a missing payload (undefined): the preload always sends {}', async () => {
    const readBrief = vi.fn(() => sampleBrief)

    expect(
      await handleBriefRequest({
        senderUrl: appFileUrl,
        payload: undefined,
        navigationTargets,
        readBrief,
      }),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })
    expect(readBrief).not.toHaveBeenCalled()
  })

  it('turns an unexpected throw into an INTERNAL envelope through guardIpcHandlerAsync', async () => {
    const leak = 'C:/private/nexuus.db: disk I/O error'

    const result = await guardIpcHandlerAsync(() =>
      request({
        readBrief: () => {
          throw new Error(leak)
        },
      }),
    )

    expect(result).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })
    expect(JSON.stringify(result)).not.toContain(leak)
  })

  it('reports a named inbox store failure as INBOX_UNAVAILABLE, without its detail', async () => {
    const result = await request({
      readBrief: () => {
        captureInbox(() => {
          throw new Database.SqliteError('C:/private/nexuus.db is locked', 'SQLITE_BUSY')
        })
        return sampleBrief
      },
    })

    expect(result).toEqual({
      ok: false,
      error: { code: 'INBOX_UNAVAILABLE', message: 'The inbox store could not be read.' },
    })
    expect(JSON.stringify(result)).not.toContain('C:/private')
  })
})

type Listener = (event: { senderFrame: { url: string } | null }, payload?: unknown) => unknown

const registerAll = (readBrief: () => Brief | Promise<Brief>): Map<string, Listener> => {
  const listeners = new Map<string, Listener>()
  const ipcMain = {
    handle: (channel: string, listener: Listener) => {
      listeners.set(channel, listener)
    },
  } as unknown as IpcMain

  registerIpcHandlers(ipcMain, {
    appInfo,
    navigationTargets,
    openExternal: async () => {},
    listInbox: () => [],
    dataSource: {
      get: () => ({ path: 'x', isDefault: true }),
      set: () => ({ path: 'x' }),
      pick: async () => null,
      check: async () => ({ status: 'missing' }),
    },
    secrets: {
      set: () => undefined,
      get: () => null,
      has: () => false,
      delete: () => false,
    } as SecretStore,
    model: { chat: async () => ({ ok: true, data: { text: '', model: '' } }) } as ModelClient,
    readWorkbookDelta: () => {
      throw new Error('the brief must not go through the workbook:delta dependency')
    },
    readBrief,
    readWorkView: () => {
      throw new Error('the brief must not go through the combined-view dependency')
    },
    readCalendarView: () => {
      throw new Error('the brief must not go through the calendar dependency')
    },
    listCommitments: () => {
      throw new Error('the brief must not go through the commitment dependency')
    },
    updater: {
      getFeed: () => ({ configured: false, host: null }),
      getState: () => ({ status: 'idle', version: null }),
      check: async () => ({ status: 'idle', version: null }),
      download: async () => ({ status: 'idle', version: null }),
      install: () => undefined,
      rollback: async () => ({ status: 'idle', version: null }),
      getChannel: () => 'alpha',
      setChannel: (channel) => channel,
    },
  } as Parameters<typeof registerIpcHandlers>[1])
  return listeners
}

const registerBriefHandler = (
  readBrief: () => Brief | Promise<Brief>,
): ((senderUrl: string | null, payload?: unknown) => Promise<unknown>) => {
  const listener = registerAll(readBrief).get(IPC_CHANNELS.briefGet)
  if (!listener) {
    throw new Error('no handler registered for brief:get')
  }
  return async (senderUrl, payload) =>
    listener({ senderFrame: senderUrl === null ? null : { url: senderUrl } }, payload)
}

describe('brief:get through registerIpcHandlers', () => {
  it('registers a handler on the brief:get channel', () => {
    expect(IPC_CHANNELS.briefGet).toBe('brief:get')
    expect([...registerAll(() => sampleBrief).keys()]).toContain('brief:get')
  })

  it('answers the trusted sender with the brief', async () => {
    const invoke = registerBriefHandler(() => sampleBrief)

    expect(await invoke(appFileUrl, {})).toEqual({ ok: true, data: sampleBrief })
    expect(await invoke('http://localhost:5173/index.html', {})).toEqual({
      ok: true,
      data: sampleBrief,
    })
  })

  it('rejects a foreign or missing sender before reading anything', async () => {
    const readBrief = vi.fn(() => sampleBrief)
    const invoke = registerBriefHandler(readBrief)
    const expected = { ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } }

    expect(await invoke('https://evil.example/', {})).toEqual(expected)
    expect(await invoke(null, {})).toEqual(expected)
    expect(readBrief).not.toHaveBeenCalled()
  })

  it.each([
    ['an extra key', { now: 1 }],
    ['undefined', undefined],
    ['null', null],
    ['a string', 'x'],
  ])('rejects %s as INVALID_PAYLOAD', async (_name, payload) => {
    const readBrief = vi.fn(() => sampleBrief)
    const invoke = registerBriefHandler(readBrief)

    expect(await invoke(appFileUrl, payload)).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })
    expect(readBrief).not.toHaveBeenCalled()
  })

  it('turns an unexpected failure into an INTERNAL envelope without leaking it', async () => {
    const leak = 'C:/private/nexuus.db: disk I/O error'
    const invoke = registerBriefHandler(() => {
      throw new Error(leak)
    })

    const result = await invoke(appFileUrl, {})

    expect(result).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })
    expect(JSON.stringify(result)).not.toContain(leak)
  })

  it('keeps the other channels registered', () => {
    const keys = [...registerAll(() => sampleBrief).keys()]

    expect(keys).toEqual(
      expect.arrayContaining([IPC_CHANNELS.workbookDelta, IPC_CHANNELS.inboxList]),
    )
  })
})

describe('brief:get with the real workbook service and inbox store', () => {
  const directories: string[] = []
  const handles: DatabaseHandle[] = []

  afterEach(() => {
    for (const handle of handles.splice(0)) handle.close()
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  const temporaryDirectory = (prefix: string): string => {
    const directory = mkdtempSync(join(tmpdir(), prefix))
    directories.push(directory)
    return directory
  }

  it('composes the glue from the spec: one now per request, inbox always present', async () => {
    const db = openDatabase(temporaryDirectory('nexuus-brief-ipc-'))
    handles.push(db)
    seedInboxIfEmpty(db)
    const folder = temporaryDirectory('nexuus-brief-ipc-folder-')
    const dataSource = createDataSourceApi(db, folder, async () => null)
    let now = T0
    const invoke = registerBriefHandler(async () => {
      const current = now
      const dataSourcePath = dataSource.get().path
      return composeBrief({
        workbook: await captureWorkbook(() =>
          readWorkbookDelta({ db, dataSourcePath, now: current }),
        ),
        inbox: captureInbox(() => listInboxItems(db)),
        dataSourcePath,
        now: current,
      })
    })

    const unwrap = (envelope: unknown): Brief => {
      const parsed = envelope as { ok: boolean; data: unknown }
      expect(parsed.ok).toBe(true)
      return briefSchema.parse(parsed.data)
    }

    // No workbook.csv: a section state, never an error envelope, and the inbox still renders.
    const first = unwrap(await invoke(appFileUrl, {}))
    expect(first.generatedAt).toBe(T0)
    expect(first.workbook).toEqual({
      status: 'missing',
      reason: 'file_missing',
      expectedPath: join(folder, 'workbook.csv'),
    })
    expect(first.inbox.unreadCount).toBe(2)
    expect(first.inbox.items.map((entry) => entry.title)).toEqual([
      'Welcome to Nexuus',
      'This is your inbox',
    ])

    writeFileSync(
      join(folder, 'workbook.csv'),
      'id,text,amount_cents,updated_at\na,hello,100,2026-03-01T00:00:00Z\n',
    )
    now = T0 + HOUR_MS
    expect(unwrap(await invoke(appFileUrl, {})).workbook).toEqual({ status: 'no-baseline' })

    writeFileSync(
      join(folder, 'workbook.csv'),
      'id,text,amount_cents,updated_at\na,hello,250,2026-03-02T00:00:00Z\nb,new,5,2026-03-02T00:00:00Z\n',
    )
    now = T0 + 2 * HOUR_MS
    const third = unwrap(await invoke(appFileUrl, {}))
    expect(third.generatedAt).toBe(T0 + 2 * HOUR_MS)
    expect(third.workbook).toMatchObject({
      status: 'ok',
      windowCovered: false,
      baselineCapturedAt: T0 + HOUR_MS,
      counts: { added: 1, changed: 1, removed: 0 },
    })
  })
})

describe('data-source:check through registerIpcHandlers', () => {
  it('answers the trusted sender with the folder state', async () => {
    const listener = registerAll(() => sampleBrief).get(IPC_CHANNELS.dataSourceCheck)
    if (!listener) {
      throw new Error('no handler registered for data-source:check')
    }

    expect(await listener({ senderFrame: { url: appFileUrl } }, { path: 'D:/work' })).toEqual({
      ok: true,
      data: { status: 'missing' },
    })
    expect(await listener({ senderFrame: { url: appFileUrl } }, { path: null })).toEqual({
      ok: true,
      data: { status: 'missing' },
    })
  })
})
