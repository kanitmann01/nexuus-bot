import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, powerMonitor, shell } from 'electron'
import { autoUpdater } from 'electron-updater'
import { IPC_CHANNELS } from '../shared/ipc-channels'
import type { AppInfo, IpcResult } from '../shared/ipc-contract'
import { createActionConfirm } from './action/action-confirm'
import { createActivityRecorder, pruneActivity } from './activity/activity-store'
import { createSaveActivityExport } from './activity/save-activity-export'
import { gatherAskContext } from './ask/ask-context'
import { createStoreReader } from './ask/store-reads'
import { createAuthService } from './auth/auth-service'
import { generateBrief, readBriefKnowledge } from './brief/agent-brief'
import {
  type ComposeBriefInput,
  captureInbox,
  captureWorkbook,
  composeBrief,
} from './brief/compose-brief'
import { createCalendarConnectApi } from './calendar/calendar-connect'
import { getCalendarPath } from './calendar/calendar-store'
import { composeCalendarView } from './calendar/calendar-view'
import { createKeyCommitmentService, readCommitmentEvents } from './calendar/commitment'
import {
  addCommitment,
  type CommitmentsResult,
  editCommitmentText,
  listCommitments,
  reopenCommitment,
  setCommitmentStatus,
} from './commitment/commitments-store'
import { createDataSourceApi } from './data-source'
import { type DatabaseHandle, openDatabase } from './database/database'
import { getLatestDigest } from './database/digest-repository'
import { listInboxItems, seedInboxIfEmpty } from './database/inbox-repository'
import { resolveDataDirectory } from './database/paths'
import {
  beginLocalGenerationCheck,
  confirmRunningVersion,
  getMailFolder,
  getRollbackTarget,
  getUpdateChannel,
  recordRunningVersion,
  setUpdateChannel,
} from './database/settings-repository'
import { hasSnapshots } from './database/workbook-snapshot-repository'
import { readReviewCalendar } from './follow-through/follow-through-calendar'
import { registerFollowThrough } from './follow-through/follow-through-ipc'
import {
  createFollowThroughService,
  type FollowThroughService,
} from './follow-through/follow-through-service'
import {
  createDefaultCardHandlers,
  type InboxCardHandler,
  plainSuggestionHandler,
} from './inbox/inbox-card-handlers'
import { createInboxCardsApi } from './inbox/inbox-card-service'
import { registerIpcHandlers } from './ipc'
import { canRunBackgroundAi } from './local-profile'
import { AgentLoop } from './loop/agent-loop'
import { createDigestStep } from './loop/digest-step'
import { createRecommendStep } from './loop/recommend-step'
import { createSourcesStep } from './loop/sources-step'
import {
  createMailCardFiler,
  createMailCardHandlers,
  type MailThreadRef,
} from './mail/mail-card-handlers'
import { createMailService } from './mail/mail-service'
import { createMemoryCapture } from './memory/memory-capture'
import { createMemoryDraftHandler } from './memory/memory-card-handlers'
import { createMemoryGate } from './memory/memory-gate'
import { createSettingsModelClient } from './model/model-settings'
import { createOnboardingLog } from './onboarding/onboarding-store'
import { createMarketplaceHost } from './plugins/marketplace'
import { createPluginHost } from './plugins/plugin-service'
import { loadIndex } from './plugins/registry'
import { TrustStore, type TrustVerifier, unavailableTrust } from './plugins/trust'
import { createPresentationDraftStore } from './presentation/presentation-draft-store'
import { createPresentationEvidenceReader } from './presentation/presentation-evidence'
import { bindPresentationOwner, registerPresentationIpc } from './presentation/presentation-ipc'
import { renderPresentationPdf, writeNewPresentationPdf } from './presentation/presentation-pdf'
import {
  createPresentationService,
  type PresentationService,
} from './presentation/presentation-service'
import { createSampleDeskApi, isSampleCalendarFile, isSampleMailFolder } from './sample-desk'
import { electronSecretCipher } from './secrets/electron-cipher'
import { createSecretStore } from './secrets/secrets'
import { isAllowedNavigationTarget, type NavigationTargets } from './security'
import { SourceWatch } from './sources/source-watch'
import { createStudioStore } from './studio/studio-store'
import { createGitHubReleaseSource, UPDATE_FEED_HOST } from './updater/github-releases'
import { isInstallTargetSupported } from './updater/install-target'
import { createUpdater } from './updater/updater'
import { composeWorkView } from './work/work-view'
import { createWorkbookConnectApi } from './workbook/workbook-connect'
import { readWorkbookDelta, workbookReadEpoch } from './workbook/workbook-delta-service'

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

/**
 * Opens the native file dialog for a calendar file (iCalendar or flow JSON).
 * Main owns it, so the renderer can never name the path it would read.
 */
const pickCalendarFile = async (): Promise<string | null> => {
  const options: Electron.OpenDialogOptions = {
    title: 'Choose your calendar file',
    properties: ['openFile'],
    filters: [{ name: 'Calendar file', extensions: ['ics', 'json'] }],
  }
  const result =
    mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)
  return result.canceled ? null : (result.filePaths[0] ?? null)
}

/** Writes the activity CSV where the user chooses (see save-activity-export). */
const saveActivityExport = createSaveActivityExport({
  showSaveDialog: (options) =>
    mainWindow && !mainWindow.isDestroyed()
      ? dialog.showSaveDialog(mainWindow, options)
      : dialog.showSaveDialog(options),
  writeFile: (path, contents) => writeFileSync(path, contents, 'utf8'),
  defaultPath: join(app.getPath('downloads'), 'activity-trail.csv'),
})

/**
 * Opens the native file dialog for a sales workbook. Main owns it, so the
 * renderer can never name the path it would read; it only receives the
 * chosen file's name back through the preview.
 */
const pickWorkbookFile = async (): Promise<string | null> => {
  const options: Electron.OpenDialogOptions = {
    title: 'Choose your sales workbook',
    properties: ['openFile'],
    filters: [{ name: 'Workbook', extensions: ['xlsx', 'csv'] }],
  }
  const result =
    mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)
  return result.canceled ? null : (result.filePaths[0] ?? null)
}

/**
 * Writes the onboarding log where the user chooses. Main owns both the native
 * dialog and the write, so a cancelled dialog can never look like a saved file.
 */
const saveOnboardingExport = async (json: string): Promise<{ saved: boolean; path?: string }> => {
  const options = {
    title: 'Export onboarding log',
    defaultPath: join(app.getPath('downloads'), 'onboarding-events.json'),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  }
  const result =
    mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return { saved: false }
  writeFileSync(result.filePath, `${json}\n`, 'utf8')
  return { saved: true, path: result.filePath }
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
let calendarDocumentGeneration = Symbol('calendar-document')
let presentation: PresentationService | undefined
let followThrough: FollowThroughService | undefined
let stopMailPolling: (() => void) | null = null
let stopSourceWatching: (() => void) | null = null
let stopAgentLoop: (() => void) | null = null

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
    backgroundColor: '#060609',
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
  bindPresentationOwner(window.webContents, (id) => {
    if (mainWindow === window) calendarDocumentGeneration = Symbol('calendar-document')
    presentation?.close(id)
    followThrough?.retire()
  })
  mainWindow = window

  // A renderer link never reaches the shell by itself: main opens external
  // pages only from an allow-listed map behind a typed IPC call.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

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
  try {
    pruneActivity(opened.sqlite)
  } catch (error) {
    console.error('Failed to prune the activity trail', error)
  }

  const appDataDir = resolveDataDirectory()
  const auth = createAuthService({ database: opened })
  const onboarding = createOnboardingLog({ database: opened })
  const dataSource = createDataSourceApi(opened, appDataDir, pickDataSourceFolder)
  const commitmentEnvelope = <T>(result: CommitmentsResult<T>): IpcResult<T> =>
    result.ok ? { ok: true, data: result.data } : { ok: false, error: result.error }
  const activity = createActivityRecorder({ database: opened })
  const memory = createMemoryGate({ database: opened, activity })
  // Mail handlers need the mail watch's mark-by-thread, and the mail watch
  // needs this card service to file: a late-bound mark (set below once the
  // mail service exists) breaks the cycle without a circular import.
  let markThreadHandledRef: (ref: MailThreadRef) => boolean = () => false
  const cardHandlers = new Map<string, InboxCardHandler>([
    ...createDefaultCardHandlers(),
    ...createMailCardHandlers((ref) => markThreadHandledRef(ref)),
  ])
  cardHandlers.set('memory_draft', createMemoryDraftHandler(memory))
  // Brief cards are plain editable suggestions until a kind handler exists;
  // the default registry fallback already resolves that way, registered here
  // so the kind's controls never depend on fallback behaviour.
  cardHandlers.set('brief', plainSuggestionHandler)
  const inboxCards = createInboxCardsApi(opened, { activity, handlers: cardHandlers })
  const mail = createMailService({
    database: opened,
    dataDirectory: appDataDir,
    clock: Date.now,
    activity,
    openExternal: (url) => shell.openExternal(url),
    prepareFlowPackage,
    fileMailCards: createMailCardFiler(inboxCards),
    dataSourcePath: () => dataSource.get().path,
    onChanged: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.mailChanged)
      }
    },
  })
  const sampleDesk = createSampleDeskApi(
    opened,
    appDataDir,
    dataSource,
    () => new Date(),
    inboxCards,
    process.env,
    (changed) => {
      if (changed.workbook) sources.invalidate('workbook')
      if (changed.calendar) sources.invalidate('calendar')
      // Preserve the existing clear poll, then notify consumers of freshness too.
      if (changed.mail) void sources.pollSource('mail')
    },
    (changed) => {
      if (changed.workbook) {
        sources.invalidate('workbook')
        void sources.readActivatedSample('workbook', () => auth.isUnlocked())
      }
      if (changed.calendar) {
        sources.invalidate('calendar')
        void sources.readActivatedSample('calendar', () => auth.isUnlocked())
      }
      if (changed.mail && auth.isUnlocked()) void sources.pollSource('mail')
    },
  )
  markThreadHandledRef = (ref) => mail.markThreadHandledRef(ref)
  // Fresh sources: workbook (hourly, through a shadow copy), calendar and
  // mail (15 minutes) re-read on intervals with no settings toggles. The
  // watcher owns freshness only; it makes no model calls.
  const sources = new SourceWatch({
    database: opened,
    dataSourcePath: () => dataSource.get().path,
    sampleSource: (id) =>
      id === 'workbook'
        ? sampleDesk.isActive()
        : id === 'calendar'
          ? isSampleCalendarFile(opened, getCalendarPath(opened))
          : isSampleMailFolder(opened, getMailFolder(opened)),
    mailStatus: () => mail.getState().status,
    pollMail: () => mail.poll(),
    tempDir: join(app.getPath('temp'), 'nexuus-bot-source-shadow'),
    clock: Date.now,
    activity,
    onChanged: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.sourcesChanged)
      }
    },
  })
  powerMonitor.on('resume', () => {
    if (auth.isUnlocked()) void sources.resume()
  })
  // The supervised loop: fresh sources first, then pre-meeting briefs. It
  // reads the interval setting at every due evaluation and makes no model
  // calls; brief filing is suppressed while the sample desk is active.
  const agentLoop = new AgentLoop({
    database: opened,
    activity,
    clock: Date.now,
    steps: [
      createSourcesStep({ pollAll: () => sources.pollAll() }),
      createRecommendStep({
        database: opened,
        cards: inboxCards,
        isSampleActive: () => sampleDesk.isActive(),
      }),
      createDigestStep({
        database: opened,
        isSampleActive: () => sampleDesk.isActive(),
        lastSteps: () => agentLoop.status().lastSteps,
      }),
    ],
    onPassComplete: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.loopChanged)
      }
    },
  })
  const startBackgroundWork = (): void => {
    mail.start()
    stopMailPolling = () => mail.stop()
    sources.start()
    stopSourceWatching = () => sources.stop()
    agentLoop.start()
    stopAgentLoop = () => agentLoop.stop()
  }
  const stopBackgroundWork = (): void => {
    mail.stop()
    stopMailPolling = null
    sources.stop()
    stopSourceWatching = null
    agentLoop.stop()
    stopAgentLoop = null
  }
  // Plugins live under the app data directory. A missing trust directory is
  // fail-closed (the default policy requires a signature); a present but
  // broken one becomes a verifier that refuses everything with its typed
  // reason, so it can never be mistaken for "no trust configured".
  const pluginRoot = join(appDataDir, 'plugins')
  const marketplaceDir = join(appDataDir, 'marketplace')
  const pluginRiskTiers = (): Record<string, string> => {
    try {
      const index = loadIndex(readFileSync(join(pluginRoot, 'index.json')))
      return Object.fromEntries(index.plugins.map((plugin) => [plugin.id, plugin.risk]))
    } catch {
      return {}
    }
  }
  // The catalog is the install source, so its yanked flags are what the runner
  // must refuse: a release yanked after it was installed stops running. A
  // missing catalog means nothing is yanked, but an unreadable one fails
  // closed (the error refuses the run) rather than silently allowing a yank.
  const pluginYankedReleases = (): ReadonlySet<string> => {
    const indexPath = join(marketplaceDir, 'index.json')
    if (!existsSync(indexPath)) return new Set()
    const index = loadIndex(readFileSync(indexPath))
    return new Set(
      index.plugins.flatMap((plugin) =>
        plugin.releases
          .filter((release) => release.yanked)
          .map((release) => `${plugin.id}@${release.version}`),
      ),
    )
  }
  const pluginTrust = ((): TrustVerifier | undefined => {
    const trustDir = join(pluginRoot, 'trust')
    if (!existsSync(trustDir)) return undefined
    try {
      return TrustStore.fromDirectory(trustDir)
    } catch (error) {
      console.error('The plugin trust store could not be loaded; plugins will not run.', error)
      return unavailableTrust(error)
    }
  })()
  const pluginHost = createPluginHost({
    installRoot: pluginRoot,
    marketplaceDir,
    workspaceDir: () => dataSource.get().path,
    trust: pluginTrust,
    riskTiers: pluginRiskTiers,
    yankedReleases: pluginYankedReleases,
  })
  const marketplace = createMarketplaceHost({
    marketplaceDir,
    installRoot: pluginRoot,
    trust: pluginTrust,
    riskTiers: pluginRiskTiers,
  })

  const model = createSettingsModelClient(opened, electronSecretCipher)
  // Reviewed memory capture: owner Assistant words only, staged as cards.
  const memoryCapture = createMemoryCapture({
    database: opened,
    model,
    cards: inboxCards,
    activity,
    isSampleActive: () => sampleDesk.isActive(),
    allowAutomaticModel: () => canRunBackgroundAi(opened) && !beginLocalGenerationCheck(opened)(),
  })
  // Today's key commitment: generation runs only when the Desk card is read
  // (first read or explicit refresh), through the ledgered model client. The
  // brief section below reads its cache and never calls this service's model.
  const keyCommitmentService = createKeyCommitmentService({
    database: opened,
    model,
    allowAutomaticModel: () => canRunBackgroundAi(opened),
  })
  // Commitment reads use the lookback reader so a just-ended meeting stays
  // selectable inside its grace window; the Calendar page reads separately.
  const briefSnapshots = new Map<
    number,
    {
      input: ComposeBriefInput
      brief: ReturnType<typeof composeBrief>
      workbookEpoch: string
      localOnly: () => boolean
      backgroundAi: boolean
    }
  >()
  let lastBriefTime = 0
  autoUpdater.forceDevUpdateConfig = !app.isPackaged
  // The updater has a dedicated Electron network session. Enforce HTTPS for
  // metadata, artifact URLs and redirects, not just the configured feed URL.
  autoUpdater.netSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !details.url.startsWith('https://') })
  })

  // One combined read, so every caller sees the same sources read the same
  // way, and a caller can pin the time it was read at.
  const readWorkView = (now = Date.now()) =>
    composeWorkView({ database: opened, dataSourcePath: dataSource.get().path, now })
  // The agent's read-store tool: one bounded, labelled read per call, over the
  // same stores the desk shows and the same read-only workbook path.
  const readStore = createStoreReader({
    database: opened,
    dataSourcePath: () => dataSource.get().path,
    activity,
  })

  presentation = createPresentationService({
    read: createPresentationEvidenceReader({
      database: opened,
      workbookFolder: () => dataSource.get().path,
    }),
    renderPdf: renderPresentationPdf,
    writePdf: writeNewPresentationPdf,
    activity,
    pickDestination: async () => {
      if (!mainWindow || mainWindow.isDestroyed()) return null
      const result = await dialog.showSaveDialog(mainWindow, {
        title: 'Save reviewed presentation',
        defaultPath: join(app.getPath('downloads'), 'nexuus-presentation.pdf'),
        filters: [{ name: 'PDF presentation', extensions: ['pdf'] }],
      })
      return result.canceled ? null : (result.filePath ?? null)
    },
  })
  registerPresentationIpc({
    ipcMain,
    service: presentation,
    drafts: createPresentationDraftStore(opened),
    navigationTargets: rendererNavigationTargets(),
    getOwner: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null),
    isUnlocked: () => auth.isUnlocked(),
  })

  followThrough = createFollowThroughService({
    database: opened,
    readCalendar: (now) => readReviewCalendar(opened, now),
  })
  registerFollowThrough({
    ipcMain,
    service: followThrough,
    isUnlocked: () => auth.isUnlocked(),
    navigationTargets: rendererNavigationTargets(),
    getOwner: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null),
  })

  registerIpcHandlers(ipcMain, {
    appInfo: appInfo(),
    navigationTargets: rendererNavigationTargets(),
    auth,
    onAuthUnlocked: startBackgroundWork,
    captureCalendarCheckOwner: (sender) => {
      const generation = calendarDocumentGeneration
      return () =>
        calendarDocumentGeneration === generation &&
        mainWindow !== null &&
        !mainWindow.isDestroyed() &&
        mainWindow.webContents === sender
    },
    onAuthLocked: () => {
      followThrough?.retire('LOCKED')
      stopBackgroundWork()
    },
    listInbox: () => listInboxItems(opened),
    inboxCards,
    dataSource,
    sampleDesk,
    gatherAskContext: () =>
      gatherAskContext({ database: opened, dataSourcePath: dataSource.get().path }),
    database: opened,
    memory,
    onOwnerTurn: async (ownerQuestion) => {
      const result = await memoryCapture.capture(ownerQuestion)
      if (result.staged > 0 && mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send(IPC_CHANNELS.mailChanged)
    },
    confirm: createActionConfirm({
      // Parent the native confirmation to the owning window so it is modal
      // rather than leaving the app interactive underneath it. D79 keeps the
      // seam injectable; a vanished window still gets a (non-modal) fallback.
      showMessageBox: (options) =>
        mainWindow && !mainWindow.isDestroyed()
          ? dialog.showMessageBox(mainWindow, options)
          : dialog.showMessageBox(options),
    }).confirm,
    readStore,
    mailEnv: process.env,
    readWorkbookDelta: (options) =>
      readWorkbookDelta({
        db: opened,
        dataSourcePath: dataSource.get().path,
        now: Date.now(),
        ...options,
      }),
    readBrief: async () => {
      const now = Math.max(Date.now(), lastBriefTime + 1)
      lastBriefTime = now
      const localOnly = beginLocalGenerationCheck(opened)
      const beganWithAutomaticAi = canRunBackgroundAi(opened)
      // Cache-only commitment section: a calendar failure must not break the
      // brief, and this read never makes a model call.
      let commitmentSection: ReturnType<(typeof keyCommitmentService)['briefSection']>
      try {
        const calendar = await readCommitmentEvents({ database: opened, now })
        commitmentSection = calendar.connected
          ? keyCommitmentService.briefSection({ ...calendar, now })
          : undefined
      } catch {
        commitmentSection = undefined
      }
      localOnly()
      // Digest section: the latest stored row only, omitted on any failure
      // or when nothing has been written yet. This read never writes.
      let digestSection: ReturnType<typeof getLatestDigest>
      try {
        const stored = getLatestDigest(opened.sqlite)
        digestSection =
          stored !== null && stored.text.length <= 1200
            ? { day: stored.day, writtenAt: stored.writtenAt, text: stored.text }
            : null
      } catch {
        digestSection = null
      }
      // The active workbook folder may have changed during the calendar read.
      const dataSourcePath = dataSource.get().path
      const workbookEpoch = workbookReadEpoch(opened)
      const input = {
        workbook: await captureWorkbook(() =>
          readWorkbookDelta({ db: opened, dataSourcePath, now }),
        ),
        inbox: captureInbox(() => listInboxItems(opened)),
        dataSourcePath,
        hadBaseline: hasSnapshots(opened, resolve(dataSourcePath)),
        sample: sampleDesk.isActive(),
        ...(commitmentSection ? { commitment: commitmentSection } : {}),
        ...(digestSection ? { digest: digestSection } : {}),
        now,
      }
      const composed = composeBrief(input)
      const backgroundAi = beganWithAutomaticAi && canRunBackgroundAi(opened)
      const brief = backgroundAi ? composed : { ...composed, backgroundAi: false as const }
      localOnly()
      briefSnapshots.set(now, { input, brief, workbookEpoch, localOnly, backgroundAi })
      if (briefSnapshots.size > 32)
        briefSnapshots.delete(briefSnapshots.keys().next().value as number)
      return brief
    },
    readBriefNarrative: async (generatedAt, mode) => {
      const snapshot = briefSnapshots.get(generatedAt)
      briefSnapshots.delete(generatedAt)
      if (!snapshot) throw new Error('Brief snapshot unavailable')
      if (snapshot.workbookEpoch !== workbookReadEpoch(opened)) {
        return {
          status: 'error',
          message: 'Workbook reading permissions changed. Refresh the Desk and try again.',
          manifest: [],
          call: null,
          retryable: false,
        }
      }
      if (mode !== 'owner-requested' && (!snapshot.backgroundAi || !canRunBackgroundAi(opened))) {
        return {
          status: 'error',
          message: 'This desk uses AI summaries only when you request one.',
          manifest: [],
          call: null,
          retryable: false,
        }
      }
      const listed = listCommitments(opened)
      const result = await generateBrief({
        ...snapshot.input,
        brief: snapshot.brief,
        localOnly: () =>
          snapshot.localOnly() || (mode !== 'owner-requested' && !canRunBackgroundAi(opened)),
        model,
        knowledge: readBriefKnowledge(memory),
        ...(listed.ok ? { commitments: listed.data } : { commitmentsError: listed.error.code }),
      })
      if (!result.narrative) throw new Error('Brief narrative unavailable')
      return result.narrative
    },
    readWorkView: () => readWorkView(),
    readCalendarView: () => composeCalendarView({ database: opened, now: Date.now() }),
    sources,
    agentLoop,
    calendar: createCalendarConnectApi({ database: opened, pickFile: pickCalendarFile }),
    workbook: createWorkbookConnectApi({
      database: opened,
      dataSourcePath: () => dataSource.get().path,
      pickFile: pickWorkbookFile,
    }),
    listCommitments: () => commitmentEnvelope(listCommitments(opened)),
    // Direct owner actions: the owner's own clicks, recorded in no proposal.
    ownerCommitments: {
      add: (text) =>
        commitmentEnvelope(addCommitment(opened, { text, id: randomUUID(), now: Date.now() })),
      edit: ({ id, text }) =>
        commitmentEnvelope(editCommitmentText(opened, { id, text, now: Date.now() })),
      setStatus: ({ id, status }) =>
        commitmentEnvelope(setCommitmentStatus(opened, { id, status, now: Date.now() })),
      reopen: (id) => commitmentEnvelope(reopenCommitment(opened, { id, now: Date.now() })),
    },
    keyCommitment: {
      read: (mode) =>
        keyCommitmentService.readCurrent({
          now: Date.now(),
          mode: mode === 'ensure' && !canRunBackgroundAi(opened) ? 'cache-only' : mode,
        }),
      toggleCheck: async (request, isActionCurrent) => {
        const calendar = await readCommitmentEvents({ database: opened, now: Date.now() })
        return keyCommitmentService.toggleCheck({
          ...request,
          ...calendar,
          now: Date.now(),
          isActionCurrent,
        })
      },
    },
    secrets: createSecretStore(opened, electronSecretCipher),
    model,
    studio: createStudioStore(join(resolveDataDirectory(), 'studio')),
    updater: createUpdater(autoUpdater, {
      ...(process.env.NEXUUS_UPDATE_FEED_URL
        ? { feedUrl: process.env.NEXUUS_UPDATE_FEED_URL }
        : {
            resolveFeed: (channel, version) =>
              createGitHubReleaseSource().resolve(channel, version),
            feedHost: UPDATE_FEED_HOST,
          }),
      installSupported: isInstallTargetSupported({
        isPackaged: app.isPackaged,
        platform: process.platform,
        resourcesPath: process.resourcesPath,
        execPath: process.execPath,
        env: process.env,
      }),
      getChannel: () => getUpdateChannel(opened),
      setChannel: (channel) => setUpdateChannel(opened, channel),
      getPreviousVersion: () => getRollbackTarget(opened, app.getVersion()),
    }),
    mail,
    pickMailFolder,
    openExternal: (url) => shell.openExternal(url),
    listPlugins: () => pluginHost.list(),
    runPlugin: (pluginId) => pluginHost.run(pluginId),
    listMarketplace: () => marketplace.list(),
    installMarketplacePlugin: (pluginId, version) => marketplace.install(pluginId, version),
    setPluginEnabled: (pluginId, enabled) => marketplace.setEnabled(pluginId, enabled),
    onboarding,
    saveOnboardingExport,
    saveActivityExport,
  })
  // Background work starts only after the local profile is unlocked.
  // The upgraded-from version becomes last known good only once a window loads.
  createWindow(() => confirmRunningVersion(opened, previousRun, app.getVersion()))

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('will-quit', () => {
  stopAgentLoop?.()
  stopAgentLoop = null
  stopSourceWatching?.()
  stopSourceWatching = null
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
