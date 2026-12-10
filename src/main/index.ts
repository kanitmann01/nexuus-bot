import { copyFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { autoUpdater } from 'electron-updater'
import { IPC_CHANNELS } from '../shared/ipc-channels'
import type { AppInfo } from '../shared/ipc-contract'
import { isInstallSupported } from '../shared/update-platform'
import { createActionConfirm } from './action/action-confirm'
import { gatherAskContext } from './ask/ask-context'
import { generateBrief, readBriefKnowledge } from './brief/agent-brief'
import { type ComposeBriefInput, captureWorkbook, composeBrief } from './brief/compose-brief'
import { createDataSourceApi } from './data-source'
import { type DatabaseHandle, openDatabase } from './database/database'
import { listInboxItems, seedInboxIfEmpty } from './database/inbox-repository'
import { resolveDataDirectory } from './database/paths'
import {
  confirmRunningVersion,
  getRollbackTarget,
  getUpdateChannel,
  recordRunningVersion,
  setUpdateChannel,
} from './database/settings-repository'
import { registerIpcHandlers } from './ipc'
import { createMailService } from './mail/mail-service'
import { createMemoryGate } from './memory/memory-gate'
import { createModelCallLedger } from './model/model-call-ledger'
import { createSettingsModelClient } from './model/model-settings'
import { electronSecretCipher } from './secrets/electron-cipher'
import { createSecretStore } from './secrets/secrets'
import { isAllowedNavigationTarget, isHttpUrl, type NavigationTargets } from './security'
import { createUpdater } from './updater/updater'
import { composeWorkView } from './work/work-view'
import { readWorkbookDelta } from './workbook/workbook-delta-service'

const rendererNavigationTargets = (): NavigationTargets => ({
  devServerUrl: process.env.ELECTRON_RENDERER_URL,
  appFileUrl: pathToFileURL(join(__dirname, '../renderer/index.html')).toString(),
})

const appInfo = (): AppInfo => ({
  version: app.getVersion(),
  electron: process.versions.electron ?? 'unknown',
  chrome: process.versions.chrome ?? 'unknown',
  node: process.versions.node,
  platform: process.platform,
})

const pickDataSourceFolder = async (): Promise<string | null> => {
  const result = await dialog.showOpenDialog({
    title: 'Choose the data Nexuus reads',
    properties: ['openDirectory', 'createDirectory'],
  })
  return result.canceled ? null : (result.filePaths[0] ?? null)
}

const pickMailFolder = async (): Promise<string | null> => {
  const result = await dialog.showOpenDialog({
    title: 'Choose the folder your mail flow writes to',
    properties: ['openDirectory', 'createDirectory'],
  })
  return result.canceled ? null : (result.filePaths[0] ?? null)
}

/** The bundled Power Automate package, in dev and in a packaged app. */
const flowPackagePath = (): string =>
  app.isPackaged
    ? join(process.resourcesPath, 'mail', 'nexuus-mail-flow.zip')
    : join(__dirname, '../../resources/power-automate/nexuus-mail-flow.zip')

/**
 * Writes the bundled flow package to Downloads and reveals it, so Connect can
 * hand the user straight to the file Power Automate's import page asks for.
 */
const prepareFlowPackage = async (): Promise<string | null> => {
  try {
    const target = join(app.getPath('downloads'), 'nexuus-mail-flow.zip')
    copyFileSync(flowPackagePath(), target)
    shell.showItemInFolder(target)
    return target
  } catch {
    return null
  }
}

let mainWindow: BrowserWindow | null = null
let stopMailPolling: (() => void) | null = null

const createWindow = (onReady?: () => void): void => {
  const targets = rendererNavigationTargets()
  const { devServerUrl } = targets
  const iconPath = app.isPackaged
    ? join(process.resourcesPath, 'icon.png')
    : join(__dirname, '../../build/icon.png')
  const icon =
    (process.platform === 'linux' || process.platform === 'win32') && existsSync(iconPath)
      ? iconPath
      : undefined
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: '#101114',
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  window.on('ready-to-show', () => {
    window.show()
    onReady?.()
  })

  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null
  })
  mainWindow = window

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigationTarget(url, targets)) {
      event.preventDefault()
    }
  })

  if (devServerUrl) {
    void window.loadURL(devServerUrl)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

let database: DatabaseHandle | null = null

void app.whenReady().then(() => {
  let opened: DatabaseHandle
  try {
    opened = openDatabase(resolveDataDirectory())
    database = opened
    seedInboxIfEmpty(opened)
  } catch (error) {
    dialog.showErrorBox(
      'Nexuus Bot could not start',
      error instanceof Error ? error.message : 'The local database could not be opened.',
    )
    app.quit()
    return
  }
  // Bookkeeping only: outside the fatal path so a bad meta row cannot stop startup.
  const previousRun = recordRunningVersion(opened, app.getVersion())

  const dataSource = createDataSourceApi(opened, resolveDataDirectory(), pickDataSourceFolder)
  const mail = createMailService({
    database: opened,
    dataDirectory: resolveDataDirectory(),
    clock: Date.now,
    openExternal: (url) => shell.openExternal(url),
    prepareFlowPackage,
    onChanged: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.mailChanged)
      }
    },
  })
  const model = createSettingsModelClient(opened, electronSecretCipher)
  const memory = createMemoryGate({ database: opened, ledger: createModelCallLedger(opened) })
  const briefSnapshots = new Map<
    number,
    { input: ComposeBriefInput; brief: ReturnType<typeof composeBrief> }
  >()
  let lastBriefTime = 0
  autoUpdater.forceDevUpdateConfig = !app.isPackaged
  // The updater has a dedicated Electron network session. Enforce HTTPS for
  // metadata, artifact URLs and redirects, not just the configured feed URL.
  autoUpdater.netSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !details.url.startsWith('https://') })
  })

  registerIpcHandlers(ipcMain, {
    appInfo: appInfo(),
    navigationTargets: rendererNavigationTargets(),
    listInbox: () => listInboxItems(opened),
    dataSource,
    gatherAskContext: () =>
      gatherAskContext({ database: opened, dataSourcePath: dataSource.get().path }),
    database: opened,
    memory,
    confirm: createActionConfirm({
      // Parent the native confirmation to the owning window so it is modal
      // rather than leaving the app interactive underneath it. D79 keeps the
      // seam injectable; a vanished window still gets a (non-modal) fallback.
      showMessageBox: (options) =>
        mainWindow && !mainWindow.isDestroyed()
          ? dialog.showMessageBox(mainWindow, options)
          : dialog.showMessageBox(options),
    }).confirm,
    readWorkbookDelta: () =>
      readWorkbookDelta({ db: opened, dataSourcePath: dataSource.get().path, now: Date.now() }),
    readBrief: () => {
      const now = Math.max(Date.now(), lastBriefTime + 1)
      lastBriefTime = now
      const dataSourcePath = dataSource.get().path
      const input = {
        workbook: captureWorkbook(() => readWorkbookDelta({ db: opened, dataSourcePath, now })),
        inbox: listInboxItems(opened),
        dataSourcePath,
        now,
      }
      const brief = composeBrief(input)
      briefSnapshots.set(now, { input, brief })
      if (briefSnapshots.size > 32)
        briefSnapshots.delete(briefSnapshots.keys().next().value as number)
      return brief
    },
    readBriefNarrative: async (generatedAt) => {
      const snapshot = briefSnapshots.get(generatedAt)
      briefSnapshots.delete(generatedAt)
      if (!snapshot) throw new Error('Brief snapshot unavailable')
      const result = await generateBrief({
        ...snapshot.input,
        brief: snapshot.brief,
        model,
        knowledge: readBriefKnowledge(memory),
      })
      if (!result.narrative) throw new Error('Brief narrative unavailable')
      return result.narrative
    },
    readWorkView: () =>
      composeWorkView({ database: opened, dataSourcePath: dataSource.get().path, now: Date.now() }),
    secrets: createSecretStore(opened, electronSecretCipher),
    model,
    updater: createUpdater(autoUpdater, {
      feedUrl: process.env.NEXUUS_UPDATE_FEED_URL,
      installSupported: isInstallSupported(process.platform),
      getChannel: () => getUpdateChannel(opened),
      setChannel: (channel) => setUpdateChannel(opened, channel),
      getPreviousVersion: () => getRollbackTarget(opened, app.getVersion()),
    }),
    mail,
    pickMailFolder,
  })
  mail.start()
  stopMailPolling = () => mail.stop()
  // The upgraded-from version becomes last known good only once a window loads.
  createWindow(() => confirmRunningVersion(opened, previousRun, app.getVersion()))

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('will-quit', () => {
  stopMailPolling?.()
  stopMailPolling = null
  database?.close()
  database = null
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
