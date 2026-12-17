import { contextBridge, ipcRenderer } from 'electron'
import type { DeskApi } from '../shared/desk-api'
import { IPC_CHANNELS } from '../shared/ipc-channels'

const deskApi: DeskApi = {
  getAuthState: () => ipcRenderer.invoke(IPC_CHANNELS.authStatus),
  setupProfile: (request) => ipcRenderer.invoke(IPC_CHANNELS.authSetup, request),
  login: (request) => ipcRenderer.invoke(IPC_CHANNELS.authLogin, request),
  logout: () => ipcRenderer.invoke(IPC_CHANNELS.authLogout),
  followThrough: (request) => ipcRenderer.invoke(IPC_CHANNELS.followThrough, request),
  getFollowThroughEntry: () => ipcRenderer.invoke(IPC_CHANNELS.followThroughEntry),
  loadPresentationEvidence: (request) => ipcRenderer.invoke(IPC_CHANNELS.presentationLoad, request),
  buildPresentationOutline: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.presentationBuild, request),
  reviewPresentation: (request) => ipcRenderer.invoke(IPC_CHANNELS.presentationReview, request),
  exportPresentation: (request) => ipcRenderer.invoke(IPC_CHANNELS.presentationExport, request),
  discardPresentation: (request) => ipcRenderer.invoke(IPC_CHANNELS.presentationDiscard, request),
  getSavedPresentationDraft: () => ipcRenderer.invoke(IPC_CHANNELS.presentationDraftGet, {}),
  savePresentationDraft: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.presentationDraftSave, request),
  discardSavedPresentationDraft: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.presentationDraftDiscard, request),
  startAsk: (request) => ipcRenderer.invoke(IPC_CHANNELS.askStart, request),
  cancelAsk: (request) => ipcRenderer.invoke(IPC_CHANNELS.askCancel, request),
  onAskEvent: (listener) => {
    const wrapper = (
      _event: Electron.IpcRendererEvent,
      payload: Parameters<typeof listener>[0],
    ): void => listener(payload)
    ipcRenderer.on(IPC_CHANNELS.askEvent, wrapper)
    let active = true
    return () => {
      if (active) ipcRenderer.removeListener(IPC_CHANNELS.askEvent, wrapper)
      active = false
    }
  },
  onActionProposed: (listener) => {
    const wrapper = (
      _event: Electron.IpcRendererEvent,
      payload: Parameters<typeof listener>[0],
    ): void => listener(payload)
    ipcRenderer.on(IPC_CHANNELS.actionProposed, wrapper)
    let active = true
    return () => {
      if (active) ipcRenderer.removeListener(IPC_CHANNELS.actionProposed, wrapper)
      active = false
    }
  },
  approveAction: (request) => ipcRenderer.invoke(IPC_CHANNELS.actionApprove, request),
  dismissAction: (request) => ipcRenderer.invoke(IPC_CHANNELS.actionDismiss, request),
  getVersion: () => ipcRenderer.invoke(IPC_CHANNELS.appGetVersion),
  listInbox: () => ipcRenderer.invoke(IPC_CHANNELS.inboxList),
  listInboxCards: () => ipcRenderer.invoke(IPC_CHANNELS.inboxCards),
  markInboxCardsSeen: (request) => ipcRenderer.invoke(IPC_CHANNELS.inboxCardSeen, request),
  acceptInboxCard: (request) => ipcRenderer.invoke(IPC_CHANNELS.inboxCardAccept, request),
  dismissInboxCard: (request) => ipcRenderer.invoke(IPC_CHANNELS.inboxCardDismiss, request),
  editInboxCard: (request) => ipcRenderer.invoke(IPC_CHANNELS.inboxCardEdit, request),
  snoozeInboxCard: (request) => ipcRenderer.invoke(IPC_CHANNELS.inboxCardSnooze, request),
  moreInfoInboxCard: (request) => ipcRenderer.invoke(IPC_CHANNELS.inboxCardMoreInfo, request),
  restoreInboxCard: (request) => ipcRenderer.invoke(IPC_CHANNELS.inboxCardRestore, request),
  listLedger: (page) => ipcRenderer.invoke(IPC_CHANNELS.ledgerList, page),
  getLedgerDetail: (request) => ipcRenderer.invoke(IPC_CHANNELS.ledgerGetDetail, request),
  clearLedger: () => ipcRenderer.invoke(IPC_CHANNELS.ledgerClear),
  listActivity: (request) => ipcRenderer.invoke(IPC_CHANNELS.activityList, request),
  exportActivity: (request) => ipcRenderer.invoke(IPC_CHANNELS.activityExport, request),
  listSettings: () => ipcRenderer.invoke(IPC_CHANNELS.settingsList),
  setSetting: (request) => ipcRenderer.invoke(IPC_CHANNELS.settingsSet, request),
  getDataSource: () => ipcRenderer.invoke(IPC_CHANNELS.dataSourceGet),
  setDataSource: (path) => ipcRenderer.invoke(IPC_CHANNELS.dataSourceSet, { path }),
  pickDataSource: () => ipcRenderer.invoke(IPC_CHANNELS.dataSourcePick),
  checkDataSource: (path) => ipcRenderer.invoke(IPC_CHANNELS.dataSourceCheck, { path }),
  setSecret: (name, value) => ipcRenderer.invoke(IPC_CHANNELS.secretSet, { name, value }),
  getSecret: (name) => ipcRenderer.invoke(IPC_CHANNELS.secretGet, { name }),
  hasSecret: (name) => ipcRenderer.invoke(IPC_CHANNELS.secretHas, { name }),
  deleteSecret: (name) => ipcRenderer.invoke(IPC_CHANNELS.secretDelete, { name }),
  getArrivalState: () => ipcRenderer.invoke(IPC_CHANNELS.arrivalGet),
  completeArrival: () => ipcRenderer.invoke(IPC_CHANNELS.arrivalComplete),
  getLocalProfile: () => ipcRenderer.invoke(IPC_CHANNELS.localProfileGet),
  saveLocalProfile: (profile) => ipcRenderer.invoke(IPC_CHANNELS.localProfileSave, profile),
  activateSampleDesk: () => ipcRenderer.invoke(IPC_CHANNELS.sampleDeskUse),
  clearSampleDesk: () => ipcRenderer.invoke(IPC_CHANNELS.sampleDeskClear),
  chatWithModel: (request) => ipcRenderer.invoke(IPC_CHANNELS.modelChat, request),
  getAiReadiness: () => ipcRenderer.invoke(IPC_CHANNELS.modelReadiness),
  getWorkbookDelta: () => ipcRenderer.invoke(IPC_CHANNELS.workbookDelta, {}),
  previewWorkbook: (request) => ipcRenderer.invoke(IPC_CHANNELS.workbookPreview, request),
  pickWorkbookFile: () => ipcRenderer.invoke(IPC_CHANNELS.workbookPickFile),
  setWorkbookMapping: (request) => ipcRenderer.invoke(IPC_CHANNELS.workbookSetMapping, request),
  clearWorkbookMapping: () => ipcRenderer.invoke(IPC_CHANNELS.workbookClearMapping),
  getBrief: () => ipcRenderer.invoke(IPC_CHANNELS.briefGet, {}),
  getBriefNarrative: (generatedAt, mode) =>
    ipcRenderer.invoke(IPC_CHANNELS.briefNarrative, { generatedAt, ...(mode ? { mode } : {}) }),
  getUpdateState: () => ipcRenderer.invoke(IPC_CHANNELS.updateState),
  checkForUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.updateCheck),
  downloadUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.updateDownload),
  installUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.updateInstall),
  getUpdateChannel: () => ipcRenderer.invoke(IPC_CHANNELS.updateGetChannel),
  setUpdateChannel: (channel) => ipcRenderer.invoke(IPC_CHANNELS.updateSetChannel, { channel }),
  getUpdateFeed: () => ipcRenderer.invoke(IPC_CHANNELS.updateGetFeed),
  rollbackUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.updateRollback),
  listMemories: (request) => ipcRenderer.invoke(IPC_CHANNELS.memoryList, request),
  correctMemory: (request) => ipcRenderer.invoke(IPC_CHANNELS.memoryCorrect, request),
  forgetMemory: (request) => ipcRenderer.invoke(IPC_CHANNELS.memoryForget, request),
  getCalendar: () => ipcRenderer.invoke(IPC_CHANNELS.calendarGet, {}),
  pickCalendarFile: () => ipcRenderer.invoke(IPC_CHANNELS.calendarPickFile),
  disconnectCalendar: () => ipcRenderer.invoke(IPC_CHANNELS.calendarDisconnect),
  getWorkView: () => ipcRenderer.invoke(IPC_CHANNELS.workViewGet, {}),
  getMailState: () => ipcRenderer.invoke(IPC_CHANNELS.mailGetState),
  setMailFolder: (request) => ipcRenderer.invoke(IPC_CHANNELS.mailSetFolder, request),
  pickMailFolder: () => ipcRenderer.invoke(IPC_CHANNELS.mailPickFolder),
  pollMail: () => ipcRenderer.invoke(IPC_CHANNELS.mailPoll),
  markMailHandled: (request) => ipcRenderer.invoke(IPC_CHANNELS.mailMarkHandled, request),
  connectMail: () => ipcRenderer.invoke(IPC_CHANNELS.mailConnect),
  openProviderConsole: (request) => ipcRenderer.invoke(IPC_CHANNELS.providerOpenConsole, request),
  downloadMailFlow: () => ipcRenderer.invoke(IPC_CHANNELS.mailDownloadFlow),
  onMailChanged: (listener) => {
    const wrapper = (): void => listener()
    ipcRenderer.on(IPC_CHANNELS.mailChanged, wrapper)
    let active = true
    return () => {
      if (active) ipcRenderer.removeListener(IPC_CHANNELS.mailChanged, wrapper)
      active = false
    }
  },
  getSourceFreshness: () => ipcRenderer.invoke(IPC_CHANNELS.sourcesFreshness, {}),
  readSourceNow: (request) => ipcRenderer.invoke(IPC_CHANNELS.sourcesReadNow, request),
  onSourcesChanged: (listener) => {
    const wrapper = (): void => listener()
    ipcRenderer.on(IPC_CHANNELS.sourcesChanged, wrapper)
    let active = true
    return () => {
      if (active) ipcRenderer.removeListener(IPC_CHANNELS.sourcesChanged, wrapper)
      active = false
    }
  },
  getLoopStatus: () => ipcRenderer.invoke(IPC_CHANNELS.loopStatus, {}),
  runLoopNow: () => ipcRenderer.invoke(IPC_CHANNELS.loopRunNow, {}),
  onLoopChanged: (listener) => {
    const wrapper = (): void => listener()
    ipcRenderer.on(IPC_CHANNELS.loopChanged, wrapper)
    let active = true
    return () => {
      if (active) ipcRenderer.removeListener(IPC_CHANNELS.loopChanged, wrapper)
      active = false
    }
  },
  listPlugins: () => ipcRenderer.invoke(IPC_CHANNELS.pluginList),
  runPlugin: (request) => ipcRenderer.invoke(IPC_CHANNELS.pluginRun, request),
  listMarketplace: () => ipcRenderer.invoke(IPC_CHANNELS.marketplaceList),
  installMarketplacePlugin: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.marketplaceInstall, request),
  setPluginEnabled: (request) => ipcRenderer.invoke(IPC_CHANNELS.pluginSetEnabled, request),
  listStudioPlugins: () => ipcRenderer.invoke(IPC_CHANNELS.studioList, {}),
  getStudioPlugin: (request) => ipcRenderer.invoke(IPC_CHANNELS.studioGet, request),
  createStudioPlugin: (request) => ipcRenderer.invoke(IPC_CHANNELS.studioCreate, request),
  updateStudioPlugin: (request) => ipcRenderer.invoke(IPC_CHANNELS.studioUpdate, request),
  deleteStudioPlugin: (request) => ipcRenderer.invoke(IPC_CHANNELS.studioDelete, request),
  publishStudioPlugin: (request) => ipcRenderer.invoke(IPC_CHANNELS.studioPublish, request),
  listStudioPublications: () => ipcRenderer.invoke(IPC_CHANNELS.studioPublicationList, {}),
  getStudioPublication: (request) => ipcRenderer.invoke(IPC_CHANNELS.studioPublicationGet, request),
  decideStudioPublication: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.studioPublicationDecide, request),
  listCommitments: () => ipcRenderer.invoke(IPC_CHANNELS.commitmentList, {}),
  addCommitment: (request) => ipcRenderer.invoke(IPC_CHANNELS.commitmentAdd, request),
  editCommitment: (request) => ipcRenderer.invoke(IPC_CHANNELS.commitmentEdit, request),
  setCommitmentStatus: (request) => ipcRenderer.invoke(IPC_CHANNELS.commitmentSetStatus, request),
  reopenCommitment: (request) => ipcRenderer.invoke(IPC_CHANNELS.commitmentReopen, request),
  getKeyCommitment: (mode = 'ensure') =>
    ipcRenderer.invoke(IPC_CHANNELS.keyCommitmentGet, { mode }),
  setKeyCommitmentCheck: (request) => ipcRenderer.invoke(IPC_CHANNELS.keyCommitmentCheck, request),
  recordOnboardingEvent: (request) => ipcRenderer.invoke(IPC_CHANNELS.onboardingRecord, request),
  exportOnboardingLog: () => ipcRenderer.invoke(IPC_CHANNELS.onboardingExport),
}

contextBridge.exposeInMainWorld('desk', deskApi)
