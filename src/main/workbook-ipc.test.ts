// @vitest-environment node
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { IpcMain } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppInfo } from '../shared/ipc-contract'
import { IPC_CHANNELS } from '../shared/ipc-contract'
import type { WorkbookDeltaResult } from '../shared/workbook'
import { createDataSourceApi } from './data-source'
import { type DatabaseHandle, openDatabase } from './database/database'
import { listSnapshots } from './database/workbook-snapshot-repository'
import { registerIpcHandlers } from './ipc'
import type { ModelClient } from './model/model-client'
import type { SecretStore } from './secrets/secrets'
import type { NavigationTargets } from './security'
import type { WorkbookConnectApi } from './workbook/workbook-connect'
import {
  chooseWorkbookFile,
  clearSavedWorkbookMapping,
  previewWorkbook,
  readWorkbookDelta,
  saveWorkbookMapping,
  WorkbookDeltaError,
} from './workbook/workbook-delta-service'

/*
 * Assumptions beyond the interface spec (pinned here):
 *  - `IpcHandlerOptions` gains
 *    `readWorkbookDelta: (options: { readOnly: true }) => WorkbookDeltaResult | Promise<WorkbookDeltaResult>`.
 *    It is always called read-only: the renderer can never supply `now`, and an inspection never
 *    captures a snapshot (the desk brief is the only baseline writer). It may throw a
 *    `WorkbookDeltaError`.
 *  - The handler maps WorkbookDeltaError codes to IPC error codes:
 *      no_data_source -> WORKBOOK_NO_DATA_SOURCE
 *      file_missing   -> WORKBOOK_FILE_MISSING
 *      invalid_csv    -> WORKBOOK_INVALID
 *      worker_failed  -> WORKBOOK_READ_FAILED
 *      source_changed -> WORKBOOK_READ_FAILED
 *    Any other exception -> INTERNAL with the generic message (nothing leaks).
 *  - The request payload is `{}` (strict); extra keys and non-objects are INVALID_PAYLOAD.
 */

const fixtures = join(__dirname, 'workbook', '__fixtures__')
const baselineFolder = join(fixtures, 'sample-baseline')
const sampleFolder = join(fixtures, 'sample')

const T0 = Date.UTC(2026, 2, 3, 8, 0, 0)
const HOUR_MS = 3_600_000

const appFileUrl = pathToFileURL('C:/app/out/renderer/index.html').toString()
const navigationTargets: NavigationTargets = { appFileUrl, devServerUrl: 'http://localhost:5173' }
const appInfo: AppInfo = {
  version: '1.2.3',
  electron: '45.6.1',
  chrome: '140.0.0.0',
  node: '24.0.0',
  platform: 'win32',
}

type Listener = (event: { senderFrame: { url: string } | null }, payload?: unknown) => unknown

/** Registers the real handlers against a fake ipcMain and returns the `workbook:delta` one. */
const registerWorkbookHandler = (
  readDelta: (options: { readOnly: true }) => WorkbookDeltaResult | Promise<WorkbookDeltaResult>,
  workbook?: WorkbookConnectApi,
): ((senderUrl: string | null, payload?: unknown) => Promise<unknown>) => {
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
    readWorkbookDelta: readDelta,
    workbook,
    readBrief: () => {
      throw new Error('the workbook:delta tests never ask for the brief')
    },
    readWorkView: () => {
      throw new Error('the workbook:delta tests never ask for the combined view')
    },
    readCalendarView: () => {
      throw new Error('the workbook:delta tests never ask for the calendar')
    },
    listCommitments: () => {
      throw new Error('the workbook:delta tests never ask for commitments')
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

  const listener = listeners.get(IPC_CHANNELS.workbookDelta)
  if (!listener) {
    throw new Error('no handler registered for workbook:delta')
  }
  return async (senderUrl, payload) =>
    listener({ senderFrame: senderUrl === null ? null : { url: senderUrl } }, payload)
}

const temporaryDirectories: string[] = []
const openHandles: DatabaseHandle[] = []

const freshDatabase = (): DatabaseHandle => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-workbook-ipc-'))
  temporaryDirectories.push(directory)
  const handle = openDatabase(directory)
  openHandles.push(handle)
  return handle
}

afterEach(() => {
  for (const handle of openHandles.splice(0)) {
    handle.close()
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const readJson = (name: string): unknown =>
  JSON.parse(readFileSync(join(fixtures, name), 'utf8')) as unknown

describe('workbook:delta through the registered IPC handler', () => {
  it('returns the committed expected delta for the fixture folder', async () => {
    const db = freshDatabase()
    // One folder that changes over time: snapshots are keyed by data source path (#104, spec: per-source history).
    const folder = mkdtempSync(join(tmpdir(), 'nexuus-workbook-ipc-source-'))
    temporaryDirectories.push(folder)
    const workbookPath = join(folder, 'workbook.csv')
    const dataSource = createDataSourceApi(db, folder, async () => null)
    let now = T0
    const invoke = registerWorkbookHandler((options) =>
      readWorkbookDelta({ db, dataSourcePath: dataSource.get().path, now, ...options }),
    )

    // Day 1: the folder holds the "before" state; nothing to compare with yet.
    copyFileSync(join(baselineFolder, 'workbook.csv'), workbookPath)
    dataSource.set(folder)
    expect(await invoke(appFileUrl, {})).toEqual(readJson('expected-no-baseline.json'))
    // The inspection above read the workbook but stored nothing.
    expect(listSnapshots(db, resolve(folder))).toEqual([])

    // The opening brief is the one reader that captures the first snapshot.
    expect(await readWorkbookDelta({ db, dataSourcePath: folder, now: T0 })).toMatchObject({
      status: 'no-baseline',
    })

    // 25 hours later the same folder holds the "after" state.
    copyFileSync(join(sampleFolder, 'workbook.csv'), workbookPath)
    dataSource.set(folder)
    now = T0 + 25 * HOUR_MS
    expect(await invoke(appFileUrl, {})).toEqual(readJson('expected-delta.json'))

    // The delta came from the brief's baseline; the inspection added no snapshot.
    expect(listSnapshots(db, resolve(folder)).map((snapshot) => snapshot.capturedAt)).toEqual([T0])
  })

  it('answers the same way for the dev server origin', async () => {
    const db = freshDatabase()
    const invoke = registerWorkbookHandler(() =>
      readWorkbookDelta({ db, dataSourcePath: sampleFolder, now: T0 }),
    )

    expect(await invoke('http://localhost:5173/index.html', {})).toEqual(
      readJson('expected-no-baseline.json'),
    )
  })

  it('never lets the payload decide now or capture: only readOnly reaches the dependency', async () => {
    const readDelta = vi.fn(
      (): WorkbookDeltaResult => ({
        status: 'no-baseline',
        baselineCapturedAt: null,
        windowCovered: false,
        delta: { added: [], removed: [], changed: [] },
      }),
    )
    const invoke = registerWorkbookHandler(readDelta)

    await invoke(appFileUrl, {})

    // Regression: the channel used to capture, so a renderer inspection could
    // advance the baseline and hide changes from the opening brief.
    expect(readDelta).toHaveBeenCalledTimes(1)
    expect(readDelta.mock.calls[0]).toEqual([{ readOnly: true }])
  })

  it('rejects a foreign sender before reading anything', async () => {
    const readDelta = vi.fn()
    const invoke = registerWorkbookHandler(readDelta as never)
    const expected = { ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } }

    expect(await invoke('https://evil.example/', {})).toEqual(expected)
    expect(await invoke('https://evil.example/', { injected: true })).toEqual(expected)
    expect(await invoke(null, {})).toEqual(expected)
    expect(readDelta).not.toHaveBeenCalled()
  })

  it.each([
    ['an extra key', { now: 1 }],
    ['a string', 'now'],
    ['a number', 42],
    ['an array', []],
    ['null', null],
  ])('rejects a non-empty request (%s) before reading anything', async (_name, payload) => {
    const readDelta = vi.fn()
    const invoke = registerWorkbookHandler(readDelta as never)

    expect(await invoke(appFileUrl, payload)).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })
    expect(readDelta).not.toHaveBeenCalled()
  })

  it('returns a typed error envelope when no data source is set', async () => {
    const db = freshDatabase()
    const invoke = registerWorkbookHandler(() =>
      readWorkbookDelta({ db, dataSourcePath: null, now: T0 }),
    )

    expect(await invoke(appFileUrl, {})).toEqual({
      ok: false,
      error: { code: 'WORKBOOK_NO_DATA_SOURCE', message: expect.any(String) },
    })
  })

  it('returns a typed error envelope when workbook.csv is missing', async () => {
    const db = freshDatabase()
    const emptyFolder = mkdtempSync(join(tmpdir(), 'nexuus-workbook-ipc-empty-'))
    temporaryDirectories.push(emptyFolder)
    const invoke = registerWorkbookHandler(() =>
      readWorkbookDelta({ db, dataSourcePath: emptyFolder, now: T0 }),
    )

    expect(await invoke(appFileUrl, {})).toEqual({
      ok: false,
      error: { code: 'WORKBOOK_FILE_MISSING', message: expect.any(String) },
    })
  })

  it('returns a typed error envelope for an invalid workbook without leaking its path', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'nexuus-workbook-ipc-bad-'))
    temporaryDirectories.push(folder)
    writeFileSync(join(folder, 'workbook.csv'), 'id,text\na,b\n')
    const db = freshDatabase()
    const invoke = registerWorkbookHandler(() =>
      readWorkbookDelta({ db, dataSourcePath: folder, now: T0 }),
    )

    const result = await invoke(appFileUrl, {})

    expect(result).toEqual({
      ok: false,
      error: { code: 'WORKBOOK_INVALID', message: expect.any(String) },
    })
    expect(JSON.stringify(result)).not.toContain(folder)
  })

  it('returns a static retry message, never the old source or its path, if an inspection raced', async () => {
    const invoke = registerWorkbookHandler(() => {
      throw new WorkbookDeltaError(
        'source_changed',
        'untrusted /private/old-file.xlsx with cell data',
      )
    })
    expect(await invoke(appFileUrl, {})).toEqual({
      ok: false,
      error: {
        code: 'WORKBOOK_READ_FAILED',
        message: 'The workbook changed during this read. Refresh and try again.',
      },
    })
  })

  it('maps a WorkbookDeltaError thrown by the dependency to its IPC code', async () => {
    const invoke = registerWorkbookHandler(() => {
      throw new WorkbookDeltaError('no_data_source', 'No data source is set.')
    })

    expect(await invoke(appFileUrl, {})).toEqual({
      ok: false,
      error: { code: 'WORKBOOK_NO_DATA_SOURCE', message: expect.any(String) },
    })
  })

  it('maps a worker failure to its own IPC code, not the file-invalid one', async () => {
    const invoke = registerWorkbookHandler(() => {
      throw new WorkbookDeltaError('worker_failed', 'The workbook worker did not finish.')
    })

    expect(await invoke(appFileUrl, {})).toEqual({
      ok: false,
      error: { code: 'WORKBOOK_READ_FAILED', message: expect.any(String) },
    })
  })

  it('turns an unexpected failure into an INTERNAL envelope without leaking it', async () => {
    const leak = 'C:/private/nexuus.db: disk I/O error'
    const invoke = registerWorkbookHandler(() => {
      throw new Error(leak)
    })

    const result = await invoke(appFileUrl, {})

    expect(result).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })
    expect(JSON.stringify(result)).not.toContain(leak)
  })
})

describe('workbook mapping channels through the registered IPC handlers', () => {
  const salesFolder = (): string => {
    const folder = mkdtempSync(join(tmpdir(), 'nexuus-workbook-mapping-ipc-'))
    temporaryDirectories.push(folder)
    writeFileSync(
      join(folder, 'sales.csv'),
      [
        'Deal,Region,Stage,Amount,Close date',
        'Acme,EU,Open,12000,2026-03-03',
        'Beta,US,Won,9000,2026-04-01',
        '',
      ].join('\n'),
    )
    return folder
  }

  const registerMapping = (db: ReturnType<typeof freshDatabase>, folder: string) => {
    const workbook: WorkbookConnectApi = {
      pickFile: async () => ({ changed: false }),
      preview: async (sheet) => {
        const preview = await previewWorkbook({ db, dataSourcePath: folder, sheet })
        return {
          fileName: preview.fileName,
          sheets: preview.sheets,
          sheet: preview.sheet,
          columns: preview.columns,
          rows: preview.rows,
          mapping: preview.mapping,
        }
      },
      setMapping: (mapping) =>
        saveWorkbookMapping({ db, dataSourcePath: folder, mapping, now: T0 }),
      clearMapping: async () => {
        clearSavedWorkbookMapping({ db, dataSourcePath: folder })
        const preview = await previewWorkbook({ db, dataSourcePath: folder })
        return {
          fileName: preview.fileName,
          sheets: preview.sheets,
          sheet: preview.sheet,
          columns: preview.columns,
          rows: preview.rows,
          mapping: preview.mapping,
        }
      },
    }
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
        throw new Error('the mapping channel tests never ask for the delta')
      },
      workbook,
      readBrief: () => {
        throw new Error('the mapping channel tests never ask for the brief')
      },
      readWorkView: () => {
        throw new Error('the mapping channel tests never ask for the work view')
      },
      readCalendarView: () => {
        throw new Error('the mapping channel tests never ask for the calendar')
      },
      listCommitments: () => {
        throw new Error('the mapping channel tests never ask for commitments')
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
    const invoke = (channel: string) => {
      const listener = listeners.get(channel)
      if (!listener) throw new Error(`no handler registered for ${channel}`)
      return async (senderUrl: string | null, payload?: unknown) =>
        listener({ senderFrame: senderUrl === null ? null : { url: senderUrl } }, payload)
    }
    return {
      preview: invoke(IPC_CHANNELS.workbookPreview),
      setMapping: invoke(IPC_CHANNELS.workbookSetMapping),
      pickFile: invoke(IPC_CHANNELS.workbookPickFile),
      clearMapping: invoke(IPC_CHANNELS.workbookClearMapping),
    }
  }

  it('previews the chosen file by name and never snapshots', async () => {
    const db = freshDatabase()
    const folder = salesFolder()
    chooseWorkbookFile({
      db,
      dataSourcePath: folder,
      filePath: join(folder, 'sales.csv'),
      now: T0,
    })
    const { preview } = registerMapping(db, folder)

    const result = await preview(appFileUrl, {})
    expect(result).toMatchObject({
      ok: true,
      data: { fileName: 'sales.csv', columns: ['Deal', 'Region', 'Stage', 'Amount', 'Close date'] },
    })
    expect(JSON.stringify(result)).not.toContain(resolve(folder))
    expect(listSnapshots(db, resolve(folder))).toEqual([])
  })

  it('rejects a foreign sender and a malformed payload before reading', async () => {
    const db = freshDatabase()
    const folder = salesFolder()
    const { preview } = registerMapping(db, folder)

    expect(await preview('https://evil.example/', {})).toMatchObject({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER' },
    })
    expect(await preview(appFileUrl, { sheet: 3 })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_PAYLOAD' },
    })
    expect(await preview(appFileUrl, { path: folder })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_PAYLOAD' },
    })
  })

  it('saves a mapping and answers the fresh preview', async () => {
    const db = freshDatabase()
    const folder = salesFolder()
    // Guard strengthened in the fix round: save accepts only the picked file
    // (or a fallback name), so the pick is recorded first, as in the app.
    chooseWorkbookFile({
      db,
      dataSourcePath: folder,
      filePath: join(folder, 'sales.csv'),
      now: T0,
    })
    const { setMapping } = registerMapping(db, folder)

    const result = await setMapping(appFileUrl, {
      fileName: 'sales.csv',
      sheet: null,
      columns: {
        deal: 'Deal',
        region: 'Region',
        stage: 'Stage',
        amount: 'Amount',
        close: 'Close date',
      },
    })
    expect(result).toMatchObject({
      ok: true,
      data: { fileName: 'sales.csv', mapping: { columns: { deal: 'Deal' } } },
    })
  })

  // Negative control: the refusal reason is the plain sentence, and nothing is saved.
  it('refuses a mapping whose amount column is missing, with the plain reason', async () => {
    const db = freshDatabase()
    const folder = salesFolder()
    chooseWorkbookFile({
      db,
      dataSourcePath: folder,
      filePath: join(folder, 'sales.csv'),
      now: T0,
    })
    const { setMapping } = registerMapping(db, folder)

    const result = await setMapping(appFileUrl, {
      fileName: 'sales.csv',
      sheet: null,
      columns: {
        deal: 'Deal',
        region: 'Region',
        stage: 'Stage',
        amount: 'Territory value',
        close: 'Close date',
      },
    })
    expect(result).toEqual({
      ok: false,
      error: {
        code: 'WORKBOOK_INVALID',
        message: 'The mapped amount column ("Territory value") is not on the sheet.',
      },
    })
    expect(listSnapshots(db, resolve(folder))).toEqual([])
  })

  it('reports a cancelled pick as unchanged', async () => {
    const db = freshDatabase()
    const folder = salesFolder()
    const { pickFile } = registerMapping(db, folder)
    expect(await pickFile(appFileUrl, undefined)).toEqual({ ok: true, data: { changed: false } })
  })

  it('clears the mapping over IPC and answers the fallback preview', async () => {
    const db = freshDatabase()
    const folder = salesFolder()
    chooseWorkbookFile({
      db,
      dataSourcePath: folder,
      filePath: join(folder, 'sales.csv'),
      now: T0,
    })
    const { setMapping, clearMapping } = registerMapping(db, folder)
    await setMapping(appFileUrl, {
      fileName: 'sales.csv',
      sheet: null,
      columns: {
        deal: 'Deal',
        region: 'Region',
        stage: 'Stage',
        amount: 'Amount',
        close: 'Close date',
      },
    })

    const cleared = await clearMapping(appFileUrl, undefined)
    expect(cleared).toMatchObject({ ok: true, data: { mapping: null } })
    expect(listSnapshots(db, resolve(folder))).toEqual([])
  })

  it('classifies a corrupt workbook preview as WORKBOOK_INVALID', async () => {
    const db = freshDatabase()
    const folder = mkdtempSync(join(tmpdir(), 'nexuus-workbook-corrupt-'))
    temporaryDirectories.push(folder)
    writeFileSync(join(folder, 'sales.xlsx'), 'not a zip')
    chooseWorkbookFile({
      db,
      dataSourcePath: folder,
      filePath: join(folder, 'sales.xlsx'),
      now: T0,
    })
    const { preview } = registerMapping(db, folder)

    expect(await preview(appFileUrl, {})).toMatchObject({
      ok: false,
      error: { code: 'WORKBOOK_INVALID' },
    })
  })
})
