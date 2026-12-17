import type {
  ApproveActionData,
  ApproveActionRequest,
  DismissActionData,
  DismissActionRequest,
  Proposal,
} from './action'
import type { LoopRunNowResult, LoopStatusResult } from './agent-loop'
import type { AskCancelRequest, AskCancelResult, AskEvent, AskRequest, AskStartResult } from './ask'
import type {
  CommitmentAddRequest,
  CommitmentEditRequest,
  CommitmentReopenRequest,
  CommitmentSetStatusRequest,
} from './commitment'
import type {
  FollowThroughEntryResult,
  FollowThroughRequest,
  FollowThroughResult,
} from './follow-through'
import type {
  InboxCardActionResult,
  InboxCardEditRequest,
  InboxCardIdRequest,
  InboxCardMoreInfoRequest,
  InboxCardSeenRequest,
  InboxCardSeenResult,
  InboxCardSnoozeRequest,
  InboxCardsResult,
} from './inbox-cards'
import type {
  ActivityExportRequest,
  ActivityExportResult,
  ActivityListRequest,
  ActivityListResult,
  AiReadinessResult,
  AppGetVersionResult,
  ArrivalCompleteResult,
  ArrivalGetResult,
  AuthLoginRequest,
  AuthSetupRequest,
  AuthStateResult,
  BriefIpcResult,
  BriefNarrativeIpcResult,
  CalendarDisconnectResult,
  CalendarPickFileResult,
  CalendarViewResult,
  CommitmentAddResult,
  CommitmentEditResult,
  CommitmentListResult,
  CommitmentReopenResult,
  CommitmentSetStatusResult,
  DataSourceCheckResult,
  DataSourceGetResult,
  DataSourcePickResult,
  DataSourceSetResult,
  InboxListResult,
  IpcResult,
  KeyCommitmentCheckResult,
  KeyCommitmentGetResult,
  LedgerClearResult,
  LedgerDetailRequest,
  LedgerDetailResult,
  LedgerListRequest,
  LedgerListResult,
  LocalProfileResult,
  MailConnectResult,
  MailDownloadFlowResult,
  MailGetStateResult,
  MailMarkHandledRequest,
  MailMarkHandledResult,
  MailPollResult,
  MailSetFolderRequest,
  MailSetFolderResult,
  MarketplaceInstallIpcResult,
  MarketplaceListIpcResult,
  MemoryCorrectRequest,
  MemoryEntry,
  MemoryForgetRequest,
  MemoryListRequest,
  ModelChatResult,
  OnboardingExportResult,
  OnboardingRecordRequest,
  OnboardingRecordResult,
  PluginListIpcResult,
  PluginRunIpcResult,
  PluginSetEnabledIpcResult,
  ProviderOpenConsoleRequest,
  ProviderOpenConsoleResult,
  SampleDeskClearResult,
  SampleDeskUseResult,
  SecretDeleteResult,
  SecretGetResult,
  SecretHasResult,
  SecretSetResult,
  SettingsListResult,
  SettingsSetRequest,
  SettingsSetResult,
  SourceReadNowRequest,
  SourcesFreshnessResult,
  SourcesReadNowResult,
  UpdateChannel,
  UpdateChannelResult,
  UpdateFeedResult,
  UpdateStateResult,
  WorkbookClearMappingResult,
  WorkbookDeltaIpcResult,
  WorkbookPickFileResult,
  WorkbookPreviewRequest,
  WorkbookPreviewResult,
  WorkbookSetMappingRequest,
  WorkbookSetMappingResult,
  WorkViewIpcResult,
} from './ipc-contract'
import type { KeyCommitmentCheckRequest, KeyCommitmentMode } from './key-commitment'
import type { LocalProfile } from './local-profile'
import type { ModelChatRequest } from './model'
import type {
  MarketplaceInstallRequest,
  PluginRunRequest,
  PluginSetEnabledRequest,
} from './plugins'
import type {
  DiscardSavedPresentationDraft,
  DiscardSavedPresentationDraftResult,
  GetSavedPresentationDraftResult,
  PresentationBuild,
  PresentationBuildResult,
  PresentationDiscard,
  PresentationDiscardResult,
  PresentationExport,
  PresentationExportResult,
  PresentationLoad,
  PresentationLoadResult,
  PresentationReview,
  PresentationReviewResult,
  SavePresentationDraft,
  SavePresentationDraftResult,
} from './presentation'
import type {
  StudioCreateRequest,
  StudioDeleteRequest,
  StudioDeleteResult,
  StudioGetResult,
  StudioIdRequest,
  StudioListResult,
  StudioPublicationDecideRequest,
  StudioPublicationIdRequest,
  StudioPublicationListResult,
  StudioPublicationResult,
  StudioPublishRequest,
  StudioUpdateRequest,
} from './studio'

/**
 * The narrow API the preload script exposes to the renderer as `window.desk`.
 * Named functions only - the renderer never sees `ipcRenderer`.
 */
export interface DeskApi {
  getAuthState(): Promise<AuthStateResult>
  setupProfile(request: AuthSetupRequest): Promise<AuthStateResult>
  login(request: AuthLoginRequest): Promise<AuthStateResult>
  logout(): Promise<AuthStateResult>
  followThrough(request: FollowThroughRequest): Promise<FollowThroughResult>
  getFollowThroughEntry(): Promise<FollowThroughEntryResult>
  loadPresentationEvidence(request: PresentationLoad): Promise<PresentationLoadResult>
  buildPresentationOutline(request: PresentationBuild): Promise<PresentationBuildResult>
  reviewPresentation(request: PresentationReview): Promise<PresentationReviewResult>
  exportPresentation(request: PresentationExport): Promise<PresentationExportResult>
  discardPresentation(request: PresentationDiscard): Promise<PresentationDiscardResult>
  getSavedPresentationDraft(): Promise<GetSavedPresentationDraftResult>
  savePresentationDraft(request: SavePresentationDraft): Promise<SavePresentationDraftResult>
  discardSavedPresentationDraft(
    request: DiscardSavedPresentationDraft,
  ): Promise<DiscardSavedPresentationDraftResult>
  startAsk(request: AskRequest): Promise<AskStartResult>
  cancelAsk(request: AskCancelRequest): Promise<AskCancelResult>
  onAskEvent(listener: (event: AskEvent) => void): () => void
  onActionProposed(listener: (proposal: Proposal) => void): () => void
  approveAction(request: ApproveActionRequest): Promise<IpcResult<ApproveActionData>>
  dismissAction(request: DismissActionRequest): Promise<IpcResult<DismissActionData>>
  getVersion(): Promise<AppGetVersionResult>
  getAiReadiness(): Promise<AiReadinessResult>
  listInbox(): Promise<InboxListResult>
  listInboxCards(): Promise<InboxCardsResult>
  markInboxCardsSeen(request: InboxCardSeenRequest): Promise<InboxCardSeenResult>
  acceptInboxCard(request: InboxCardIdRequest): Promise<InboxCardActionResult>
  dismissInboxCard(request: InboxCardIdRequest): Promise<InboxCardActionResult>
  editInboxCard(request: InboxCardEditRequest): Promise<InboxCardActionResult>
  snoozeInboxCard(request: InboxCardSnoozeRequest): Promise<InboxCardActionResult>
  moreInfoInboxCard(request: InboxCardMoreInfoRequest): Promise<InboxCardActionResult>
  restoreInboxCard(request: InboxCardIdRequest): Promise<InboxCardActionResult>
  listLedger(page?: LedgerListRequest): Promise<LedgerListResult>
  getLedgerDetail(request: LedgerDetailRequest): Promise<LedgerDetailResult>
  clearLedger(): Promise<LedgerClearResult>
  listActivity(request?: ActivityListRequest): Promise<ActivityListResult>
  exportActivity(request?: ActivityExportRequest): Promise<ActivityExportResult>
  listSettings(): Promise<SettingsListResult>
  setSetting(request: SettingsSetRequest): Promise<SettingsSetResult>
  getDataSource(): Promise<DataSourceGetResult>
  setDataSource(path: string | null): Promise<DataSourceSetResult>
  pickDataSource(): Promise<DataSourcePickResult>
  checkDataSource(path: string | null): Promise<DataSourceCheckResult>
  setSecret(name: string, value: string): Promise<SecretSetResult>
  getSecret(name: string): Promise<SecretGetResult>
  hasSecret(name: string): Promise<SecretHasResult>
  deleteSecret(name: string): Promise<SecretDeleteResult>
  getArrivalState(): Promise<ArrivalGetResult>
  completeArrival(): Promise<ArrivalCompleteResult>
  getLocalProfile(): Promise<LocalProfileResult>
  saveLocalProfile(profile: LocalProfile): Promise<LocalProfileResult>
  activateSampleDesk(): Promise<SampleDeskUseResult>
  clearSampleDesk(): Promise<SampleDeskClearResult>
  chatWithModel(request: ModelChatRequest): Promise<ModelChatResult>
  getWorkbookDelta(): Promise<WorkbookDeltaIpcResult>
  previewWorkbook(request: WorkbookPreviewRequest): Promise<WorkbookPreviewResult>
  pickWorkbookFile(): Promise<WorkbookPickFileResult>
  setWorkbookMapping(request: WorkbookSetMappingRequest): Promise<WorkbookSetMappingResult>
  clearWorkbookMapping(): Promise<WorkbookClearMappingResult>
  getBrief(): Promise<BriefIpcResult>
  getBriefNarrative(generatedAt: number, mode?: 'owner-requested'): Promise<BriefNarrativeIpcResult>
  getUpdateState(): Promise<UpdateStateResult>
  checkForUpdate(): Promise<UpdateStateResult>
  downloadUpdate(): Promise<UpdateStateResult>
  installUpdate(): Promise<UpdateStateResult>
  getUpdateChannel(): Promise<UpdateChannelResult>
  setUpdateChannel(channel: UpdateChannel): Promise<UpdateChannelResult>
  getUpdateFeed(): Promise<UpdateFeedResult>
  rollbackUpdate(): Promise<UpdateStateResult>
  listMemories(request: MemoryListRequest): Promise<IpcResult<MemoryEntry[]>>
  correctMemory(request: MemoryCorrectRequest): Promise<IpcResult<MemoryEntry>>
  forgetMemory(request: MemoryForgetRequest): Promise<IpcResult<MemoryEntry>>
  getCalendar(): Promise<CalendarViewResult>
  pickCalendarFile(): Promise<CalendarPickFileResult>
  disconnectCalendar(): Promise<CalendarDisconnectResult>
  getWorkView(): Promise<WorkViewIpcResult>
  getMailState(): Promise<MailGetStateResult>
  setMailFolder(request: MailSetFolderRequest): Promise<MailSetFolderResult>
  pickMailFolder(): Promise<MailSetFolderResult>
  pollMail(): Promise<MailPollResult>
  markMailHandled(request: MailMarkHandledRequest): Promise<MailMarkHandledResult>
  connectMail(): Promise<MailConnectResult>
  openProviderConsole(request: ProviderOpenConsoleRequest): Promise<ProviderOpenConsoleResult>
  downloadMailFlow(): Promise<MailDownloadFlowResult>
  onMailChanged(listener: () => void): () => void
  getSourceFreshness(): Promise<SourcesFreshnessResult>
  readSourceNow(request: SourceReadNowRequest): Promise<SourcesReadNowResult>
  onSourcesChanged(listener: () => void): () => void
  getLoopStatus(): Promise<LoopStatusResult>
  runLoopNow(): Promise<LoopRunNowResult>
  onLoopChanged(listener: () => void): () => void
  listPlugins(): Promise<PluginListIpcResult>
  runPlugin(request: PluginRunRequest): Promise<PluginRunIpcResult>
  listMarketplace(): Promise<MarketplaceListIpcResult>
  installMarketplacePlugin(request: MarketplaceInstallRequest): Promise<MarketplaceInstallIpcResult>
  setPluginEnabled(request: PluginSetEnabledRequest): Promise<PluginSetEnabledIpcResult>
  listStudioPlugins(): Promise<StudioListResult>
  getStudioPlugin(request: StudioIdRequest): Promise<StudioGetResult>
  createStudioPlugin(request: StudioCreateRequest): Promise<StudioGetResult>
  updateStudioPlugin(request: StudioUpdateRequest): Promise<StudioGetResult>
  deleteStudioPlugin(request: StudioDeleteRequest): Promise<StudioDeleteResult>
  publishStudioPlugin(request: StudioPublishRequest): Promise<StudioPublicationResult>
  listStudioPublications(): Promise<StudioPublicationListResult>
  getStudioPublication(request: StudioPublicationIdRequest): Promise<StudioPublicationResult>
  decideStudioPublication(request: StudioPublicationDecideRequest): Promise<StudioPublicationResult>
  listCommitments(): Promise<CommitmentListResult>
  addCommitment(request: CommitmentAddRequest): Promise<CommitmentAddResult>
  editCommitment(request: CommitmentEditRequest): Promise<CommitmentEditResult>
  setCommitmentStatus(request: CommitmentSetStatusRequest): Promise<CommitmentSetStatusResult>
  reopenCommitment(request: CommitmentReopenRequest): Promise<CommitmentReopenResult>
  getKeyCommitment(mode?: KeyCommitmentMode): Promise<KeyCommitmentGetResult>
  setKeyCommitmentCheck(request: KeyCommitmentCheckRequest): Promise<KeyCommitmentCheckResult>
  recordOnboardingEvent(request: OnboardingRecordRequest): Promise<OnboardingRecordResult>
  exportOnboardingLog(): Promise<OnboardingExportResult>
}
