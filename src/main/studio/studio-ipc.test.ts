// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { IpcMain } from 'electron'
import { afterEach, describe, expect, it } from 'vitest'
import { IPC_CHANNELS } from '../../shared/ipc-channels'
import type { AppInfo } from '../../shared/ipc-contract'
import type { StudioPluginDraft } from '../../shared/studio'
import { STUDIO_DOCUMENT_MAX_BYTES } from '../../shared/studio'
import { registerIpcHandlers } from '../ipc'
import type { NavigationTargets } from '../security'
import { handleStudioRequest, type StudioOperation } from './studio-ipc'
import { createStudioStore, type StudioStore } from './studio-store'

const appFileUrl = pathToFileURL('C:/app/out/renderer/index.html').toString()
const devServerUrl = 'http://localhost:5173'
const navigationTargets: NavigationTargets = { appFileUrl, devServerUrl }

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const freshStore = (): StudioStore => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-studio-ipc-'))
  directories.push(directory)
  return createStudioStore(directory, { now: () => 1000, newPendingId: () => 'pub-fixed' })
}

const draft = (overrides: Partial<StudioPluginDraft> = {}): StudioPluginDraft => ({
  id: 'studio-demo',
  name: 'Studio demo',
  version: '0.1.0',
  summary: 'A plugin created in the Studio.',
  category: 'reference',
  tags: ['demo'],
  icon: 'plugin',
  license: 'MIT',
  manifest: { schemaVersion: 2, id: 'studio-demo' },
  widgetUi: { type: 'card', elements: [] },
  sample: { bindings: { value: 0 }, state: 'ok' },
  ...overrides,
})

const validation = { ok: true, failures: [] }

const invoke = (
  store: StudioStore | null,
  operation: StudioOperation,
  payload: unknown,
  senderUrl: string | null = appFileUrl,
): unknown => handleStudioRequest({ senderUrl, payload, navigationTargets, store }, operation)

const refusal = (code: string) => ({ ok: false, error: { code, message: expect.any(String) } })

describe('Studio IPC handler', () => {
  it('answers a trusted sender on the app file and the dev server', () => {
    const store = freshStore()
    expect(invoke(store, 'list', {})).toEqual({ ok: true, data: { plugins: [] } })
    expect(invoke(store, 'list', {}, `${devServerUrl}/index.html`)).toEqual({
      ok: true,
      data: { plugins: [] },
    })
  })

  it('rejects a foreign or missing sender before touching the store', () => {
    const store = freshStore()

    expect(invoke(store, 'create', { draft: draft() }, 'https://evil.example/')).toEqual(
      refusal('UNTRUSTED_SENDER'),
    )
    expect(invoke(store, 'create', { draft: draft() }, null)).toEqual(refusal('UNTRUSTED_SENDER'))
    expect(store.list()).toEqual([])
  })

  it.each<[StudioOperation, unknown]>([
    ['list', { extra: true }],
    ['list', undefined],
    ['get', {}],
    ['get', { id: 'Not An Id' }],
    ['create', { draft: { ...draft(), tags: Array.from({ length: 9 }, () => 'tag') } }],
    ['create', { draft: { ...draft(), version: 'one' } }],
    [
      'create',
      { draft: { ...draft(), manifest: { payload: 'a'.repeat(STUDIO_DOCUMENT_MAX_BYTES) } } },
    ],
    [
      'create',
      {
        draft: {
          ...draft(),
          // Under the limit counted in UTF-16 units, over it counted in UTF-8 bytes.
          manifest: { payload: 'é'.repeat(Math.floor(STUDIO_DOCUMENT_MAX_BYTES / 2) + 16) },
        },
      },
    ],
    ['update', { draft: draft() }],
    ['delete', { id: 'studio-demo', revision: 0 }],
    ['publish', { id: 'studio-demo', revision: 1, changelog: 'x', validation }],
    [
      'publish',
      { id: 'studio-demo', revision: 1, changelog: 'x', licenseGrant: false, validation },
    ],
    ['publication-list', null],
    ['publication-get', { pendingId: '' }],
    [
      'publication-decide',
      { pendingId: 'pub-fixed', revision: 1, decision: { decision: 'reject' } },
    ],
  ])('rejects %s payload as INVALID_PAYLOAD', (operation, payload) => {
    expect(invoke(freshStore(), operation, payload)).toEqual(refusal('INVALID_PAYLOAD'))
  })

  it('creates, reads, updates and deletes a plugin', () => {
    const store = freshStore()

    expect(invoke(store, 'create', { draft: draft() })).toEqual({
      ok: true,
      data: { plugin: store.get('studio-demo') },
    })
    expect(invoke(store, 'get', { id: 'studio-demo' })).toEqual({
      ok: true,
      data: { plugin: store.get('studio-demo') },
    })
    expect(invoke(store, 'update', { draft: draft({ name: 'Renamed' }), revision: 1 })).toEqual({
      ok: true,
      data: { plugin: store.get('studio-demo') },
    })
    expect(store.get('studio-demo')?.revision).toBe(2)
    expect(invoke(store, 'delete', { id: 'studio-demo', revision: 2 })).toEqual({
      ok: true,
      data: { id: 'studio-demo', deleted: true },
    })
    expect(store.list()).toEqual([])
  })

  it('keeps a store refusal as its own code', () => {
    const store = freshStore()
    invoke(store, 'create', { draft: draft() })

    expect(invoke(store, 'create', { draft: draft() })).toEqual(refusal('STUDIO_DUPLICATE_ID'))
    expect(invoke(store, 'update', { draft: draft(), revision: 9 })).toEqual(
      refusal('STUDIO_REVISION_CONFLICT'),
    )
    expect(invoke(store, 'get', { id: 'ghost' })).toEqual(refusal('STUDIO_NOT_FOUND'))
    expect(invoke(store, 'delete', { id: 'ghost', revision: 1 })).toEqual(
      refusal('STUDIO_NOT_FOUND'),
    )
    expect(invoke(store, 'publication-get', { pendingId: 'ghost' })).toEqual(
      refusal('STUDIO_NOT_FOUND'),
    )
    expect(
      invoke(store, 'publish', {
        id: 'studio-demo',
        revision: 1,
        changelog: 'One',
        licenseGrant: true,
        validation: { ok: false, failures: [{ code: 'manifest:id', message: 'Missing id.' }] },
      }),
    ).toEqual(refusal('STUDIO_VALIDATION_FAILED'))
    expect(store.listPublications()).toEqual([])
  })

  it('publishes and decides through the publication channels', () => {
    const store = freshStore()
    invoke(store, 'create', { draft: draft() })

    expect(
      invoke(store, 'publish', {
        id: 'studio-demo',
        revision: 1,
        changelog: 'First release',
        licenseGrant: true,
        validation,
      }),
    ).toEqual({ ok: true, data: { publication: store.getPublication('pub-fixed') } })
    expect(invoke(store, 'publication-list', {})).toEqual({
      ok: true,
      data: { publications: store.listPublications() },
    })
    expect(invoke(store, 'publication-get', { pendingId: 'pub-fixed' })).toEqual({
      ok: true,
      data: { publication: store.getPublication('pub-fixed') },
    })
    expect(
      invoke(store, 'publication-decide', {
        pendingId: 'pub-fixed',
        revision: 1,
        decision: { decision: 'reject', reason: 'The sample is wrong.' },
      }),
    ).toEqual({ ok: true, data: { publication: store.getPublication('pub-fixed') } })
    expect(store.getPublication('pub-fixed')?.status).toBe('rejected')
  })

  it('says the store is unavailable when the app was wired without one', () => {
    expect(invoke(null, 'list', {})).toEqual(refusal('STUDIO_UNAVAILABLE'))
  })
})

type Listener = (event: { senderFrame: { url: string } | null }, payload?: unknown) => unknown

const appInfo: AppInfo = {
  version: '0.2.0-alpha.1',
  electron: '45.6.1',
  chrome: '140.0.0.0',
  node: '24.0.0',
  platform: 'win32',
}

const registerAll = (studio: StudioStore): Map<string, Listener> => {
  const listeners = new Map<string, Listener>()
  const ipcMain = {
    handle: (channel: string, listener: Listener) => {
      listeners.set(channel, listener)
    },
  } as unknown as IpcMain

  registerIpcHandlers(ipcMain, {
    appInfo,
    navigationTargets,
    listInbox: () => [],
    dataSource: {
      get: () => ({ path: 'x', isDefault: true }),
      set: () => ({ path: 'x' }),
      pick: async () => null,
    },
    secrets: { set: () => undefined, get: () => null, has: () => false, delete: () => false },
    model: { chat: async () => ({ ok: true, data: { text: '', model: '' } }) },
    readWorkbookDelta: () => {
      throw new Error('no workbook in a Studio test')
    },
    readBrief: () => {
      throw new Error('no brief in a Studio test')
    },
    readWorkView: async () => {
      throw new Error('no work view in a Studio test')
    },
    updater: {
      getFeed: () => ({ configured: false, host: null }),
      getState: () => ({ status: 'idle', version: null }),
      check: async () => ({ status: 'idle', version: null }),
      download: async () => ({ status: 'idle', version: null }),
      install: () => undefined,
      rollback: async () => ({ status: 'idle', version: null }),
      getChannel: () => 'alpha',
      setChannel: (channel: string) => channel,
    },
    studio,
  } as unknown as Parameters<typeof registerIpcHandlers>[1])

  return listeners
}

describe('Studio channels through registerIpcHandlers', () => {
  const channels: [keyof typeof IPC_CHANNELS, string][] = [
    ['studioList', 'studio:list'],
    ['studioGet', 'studio:get'],
    ['studioCreate', 'studio:create'],
    ['studioUpdate', 'studio:update'],
    ['studioDelete', 'studio:delete'],
    ['studioPublish', 'studio:publish'],
    ['studioPublicationList', 'studio:publication-list'],
    ['studioPublicationGet', 'studio:publication-get'],
    ['studioPublicationDecide', 'studio:publication-decide'],
  ]

  it.each(channels)('registers %s as %s', (key, channel) => {
    expect(IPC_CHANNELS[key]).toBe(channel)
    expect([...registerAll(freshStore()).keys()]).toContain(channel)
  })

  it('answers through the registered listener and keeps the sender check', () => {
    const listener = registerAll(freshStore()).get(IPC_CHANNELS.studioCreate)
    if (!listener) throw new Error('no handler registered for studio:create')

    expect(listener({ senderFrame: { url: appFileUrl } }, { draft: draft() })).toEqual({
      ok: true,
      data: { plugin: expect.objectContaining({ id: 'studio-demo', revision: 1 }) },
    })
    expect(
      listener({ senderFrame: { url: 'https://evil.example/' } }, { draft: draft({ id: 'evil' }) }),
    ).toEqual(refusal('UNTRUSTED_SENDER'))
  })
})
