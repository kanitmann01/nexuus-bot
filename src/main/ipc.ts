import { basename } from 'node:path'
import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import {
  type LoopRunNowResult,
  type LoopStatus,
  type LoopStatusResult,
  loopRunNowDataSchema,
  loopRunNowRequestSchema,
  loopStatusRequestSchema,
  loopStatusSchema,
} from '../shared/agent-loop'
import { type Brief, briefNarrativeSchema, briefSchema } from '../shared/brief'
import { type CalendarView, calendarViewSchema } from '../shared/calendar'
import {
  type Commitment,
  commitmentAddRequestSchema,
  commitmentEditRequestSchema,
  commitmentListRequestSchema,
  commitmentReopenRequestSchema,
  commitmentSetStatusRequestSchema,
} from '../shared/commitment'
import {
  type ActivityExportResult,
  type ActivityListResult,
  type AiReadinessResult,
  type AppGetVersionResult,
  type AppInfo,
  type ArrivalCompleteResult,
  type ArrivalGetResult,
  type AuthState,
  activityExportRequestSchema,
  activityListDataSchema,
  activityListRequestSchema,
  aiReadinessRequestSchema,
  appGetVersionRequestSchema,
  arrivalCompleteRequestSchema,
  arrivalGetRequestSchema,
  authLoginRequestSchema,
  authLogoutRequestSchema,
  authSetupRequestSchema,
  authStateSchema,
  authStatusRequestSchema,
  type BriefIpcResult,
  type BriefNarrativeIpcResult,
  briefGetRequestSchema,
  briefNarrativeRequestSchema,
  type CalendarDisconnectResult,
  type CalendarPickFileData,
  type CalendarPickFileResult,
  type CalendarViewResult,
  type CommitmentListResult,
  calendarDisconnectRequestSchema,
  calendarPickFileDataSchema,
  calendarPickFileRequestSchema,
  calendarViewRequestSchema,
  type DataSourceCheckResult,
  type DataSourceGetResult,
  type DataSourcePickResult,
  type DataSourceSetResult,
  dataSourceCheckRequestSchema,
  dataSourceCheckSchema,
  dataSourceGetRequestSchema,
  dataSourcePickRequestSchema,
  dataSourceSetRequestSchema,
  type InboxItem,
  type InboxListResult,
  IPC_CHANNELS,
  type IpcError,
  type IpcErrorCode,
  type IpcResult,
  inboxListRequestSchema,
  type KeyCommitmentCheckResult,
  type KeyCommitmentGetResult,
  type LedgerClearResult,
  type LedgerDetailResult,
  type LedgerListResult,
  type LocalProfileResult,
  ledgerClearRequestSchema,
  ledgerDetailRequestSchema,
  ledgerDetailSchema,
  ledgerEntrySchema,
  ledgerListRequestSchema,
  localProfileGetRequestSchema,
  type MailConnectResult,
  type MailDownloadFlowResult,
  type MailGetStateResult,
  type MailMarkHandledResult,
  type MailPollResult,
  type MailSetFolderResult,
  type MailStateViewIpc,
  type MemoryEntry,
  type ModelChatResult,
  mailConnectRequestSchema,
  mailDownloadFlowRequestSchema,
  mailGetStateRequestSchema,
  mailMarkHandledRequestSchema,
  mailPollRequestSchema,
  mailSetFolderRequestSchema,
  memoryCorrectRequestSchema,
  memoryEntrySchema,
  memoryForgetRequestSchema,
  memoryListRequestSchema,
  type OnboardingExportResult,
  type OnboardingRecordResult,
  onboardingExportRequestSchema,
  onboardingRecordRequestSchema,
  type ProviderOpenConsoleResult,
  providerOpenConsoleRequestSchema,
  type SampleDeskClearResult,
  type SampleDeskUseResult,
  type SecretDeleteResult,
  type SecretGetResult,
  type SecretHasResult,
  type SecretSetResult,
  type SettingsListResult,
  type SettingsSetResult,
  type SourcesFreshnessResult,
  type SourcesReadNowResult,
  sampleDeskClearRequestSchema,
  sampleDeskUseRequestSchema,
  secretNameRequestSchema,
  secretSetRequestSchema,
  settingsListRequestSchema,
  settingsSetRequestSchema,
  sourcesFreshnessRequestSchema,
  type UpdateChannel,
  type UpdateFeed,
  type UpdateStateResult,
  updateFeedSchema,
  updateRequestSchema,
  updateSetChannelRequestSchema,
  updateStateSchema,
  type WorkbookClearMappingResult,
  type WorkbookDeltaIpcResult,
  type WorkbookPickFileData,
  type WorkbookPickFileResult,
  type WorkbookPreviewData,
  type WorkbookPreviewResult,
  type WorkbookSetMappingResult,
  type WorkViewIpcResult,
  workbookClearMappingRequestSchema,
  workbookDeltaRequestSchema,
  workbookPickFileDataSchema,
  workbookPickFileRequestSchema,
  workbookPreviewDataSchema,
  workbookPreviewRequestSchema,
  workbookSetMappingRequestSchema,
  workViewGetRequestSchema,
} from '../shared/ipc-contract'
import {
  type KeyCommitment,
  type KeyCommitmentCheckRequest,
  type KeyCommitmentMode,
  keyCommitmentCheckRequestSchema,
  keyCommitmentGetRequestSchema,
  keyCommitmentSchema,
} from '../shared/key-commitment'
import { localProfileSchema } from '../shared/local-profile'
import { type ModelErrorKind, modelChatRequestSchema } from '../shared/model'
import type { MarketplaceEntry, PluginRunResult, PluginSummary } from '../shared/plugins'
import { SETTINGS_IN_EFFECT } from '../shared/settings'
import {
  type SourceFreshnessRow,
  type SourcesFreshness,
  sourceReadNowRequestSchema,
  sourcesFreshnessSchema,
} from '../shared/sources'
import { type WorkView, workViewSchema } from '../shared/work-view'
import {
  type WorkbookDeltaResult,
  type WorkbookMapping,
  workbookDeltaResultSchema,
} from '../shared/workbook'
import {
  type ActivityRecorder,
  buildActivityCsv,
  calendarCheckReceipt,
  createActivityRecorder,
  listActivity,
  listActivityForExport,
  recordSafely,
} from './activity/activity-store'
import { createAskService } from './ask/ask-service'
import type { StoreReader } from './ask/store-reads'
import { AuthError, type AuthService } from './auth/auth-service'
import { InboxUnavailableError } from './brief/compose-brief'
import type { CalendarConnectApi } from './calendar/calendar-connect'
import { CalendarFileError } from './calendar/calendar-file'
import { getCalendarPath } from './calendar/calendar-store'
import type { SavedCalendarCheck } from './calendar/commitment'
import type { DataSourceApi } from './data-source'
import type { DatabaseHandle } from './database/database'
import {
  getSetting,
  isArrivalCompleted,
  markArrivalCompleted,
} from './database/settings-repository'
import type { InboxCardsApi } from './inbox/inbox-card-service'
import {
  handleInboxCardAccept,
  handleInboxCardDismiss,
  handleInboxCardEdit,
  handleInboxCardMoreInfo,
  handleInboxCardRestore,
  handleInboxCardSeen,
  handleInboxCardSnooze,
  handleInboxCards,
} from './inbox/inbox-cards-ipc'
import { ensureFirstRunProfile, readLocalProfile, saveLocalProfile } from './local-profile'
import { MAIL_FOLDER_MESSAGES, MailFolderError } from './mail/mail-core'
import type { MailService } from './mail/mail-service'
import type { MemoryGate, MemoryRecord, MemoryResult } from './memory/memory-gate'
import {
  clearFinished as clearModelCalls,
  list as listModelCalls,
  detail as modelCallDetail,
} from './model/model-call-ledger'
import type { ModelClient } from './model/model-client'
import { readModelReadiness } from './model/model-settings'
import type { OnboardingLog } from './onboarding/onboarding-store'
import {
  handleMarketplaceInstallRequest,
  handleMarketplaceListRequest,
  handlePluginListRequest,
  handlePluginRunRequest,
  handlePluginSetEnabledRequest,
} from './plugins/plugin-ipc'
import type { SampleDeskApi } from './sample-desk'
import { SecretReadError, SecretStorageUnavailableError, type SecretStore } from './secrets/secrets'
import { isAllowedNavigationTarget, type NavigationTargets } from './security'
import { openProviderConsole } from './settings/provider-console'
import { listSettingEntries, setSettingEntry } from './settings/settings-store'
import { handleStudioRequest, type StudioOperation } from './studio/studio-ipc'
import type { StudioStore } from './studio/studio-store'
import { type UpdateErrorCode, type Updater, UpdaterError } from './updater/updater'
import type { WorkbookConnectApi } from './workbook/workbook-connect'
import {
  SOURCE_CHANGED_MESSAGE,
  WORKBOOK_PAUSED_MESSAGE,
  WorkbookDeltaError,
} from './workbook/workbook-delta-service'
import { workbookPath } from './workbook/workbook-files'
import { workbookSourceName } from './workbook/workbook-format'

export type { WorkbookConnectApi }

const failure = (
  code: IpcErrorCode,
  message: string,
  field?: IpcError['field'],
): { ok: false; error: IpcError } => ({
  ok: false,
  error: { code, message, ...(field ? { field } : {}) },
})

/**
 * Runs a handler and converts an unexpected exception into the typed INTERNAL
 * envelope. The exception itself never crosses the bridge, so no stack trace or
 * implementation detail can leak into the renderer.
 */
export const guardIpcHandler = <T>(run: () => IpcResult<T>): IpcResult<T> => {
  try {
    return run()
  } catch {
    return failure('INTERNAL', 'The app could not complete the request.')
  }
}

/** The async twin of `guardIpcHandler`, for handlers that await native dialogs. */
export const guardIpcHandlerAsync = async <T>(
  run: () => Promise<IpcResult<T>>,
): Promise<IpcResult<T>> => {
  try {
    return await run()
  } catch {
    return failure('INTERNAL', 'The app could not complete the request.')
  }
}

export interface GetVersionInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly appInfo: AppInfo
  readonly navigationTargets: NavigationTargets
}

/**
 * Pure handler for `app:get-version`: trust the sender first, then validate the
 * payload, and only then do any work. Kept free of Electron so it is unit
 * testable without a running app.
 */
export const handleGetVersion = (input: GetVersionInput): AppGetVersionResult => {
  const { senderUrl, payload, appInfo, navigationTargets } = input

  if (!senderUrl || !isAllowedNavigationTarget(senderUrl, navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }

  const request = appGetVersionRequestSchema.safeParse(payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }

  return { ok: true, data: appInfo }
}

/** The freshness surface the IPC layer needs, without depending on the watcher class. */
export interface SourceWatchLike {
  snapshot(): SourcesFreshness
  pollSource(id: SourceFreshnessRow['id']): Promise<SourceFreshnessRow>
}

/** The loop surface the IPC layer needs, without depending on the loop class. */
export interface AgentLoopLike {
  status(): LoopStatus
  runNow(): boolean
}

export interface IpcHandlerOptions {
  readonly appInfo: AppInfo
  readonly navigationTargets: NavigationTargets
  readonly auth?: AuthService | undefined
  readonly onAuthUnlocked?: (() => void) | undefined
  readonly onAuthLocked?: (() => void) | undefined
  readonly captureCalendarCheckOwner?: ((sender: WebContents) => () => boolean) | undefined
  readonly listInbox: () => InboxItem[]
  readonly inboxCards?: InboxCardsApi | undefined
  readonly dataSource: DataSourceApi
  readonly sampleDesk?: SampleDeskApi | undefined
  readonly secrets: SecretStore
  readonly model: ModelClient
  readonly readWorkbookDelta: (
    options: WorkbookReadOptions,
  ) => WorkbookDeltaResult | Promise<WorkbookDeltaResult>
  readonly readBrief: () => Brief | Promise<Brief>
  readonly readBriefNarrative?: (
    generatedAt: number,
    mode?: 'owner-requested',
  ) => Promise<NonNullable<Brief['narrative']>>
  readonly readWorkView: () => Promise<WorkView>
  readonly readCalendarView: () => Promise<CalendarView>
  readonly calendar?: CalendarConnectApi | undefined
  readonly workbook?: WorkbookConnectApi | undefined
  readonly sources?: SourceWatchLike | undefined
  readonly agentLoop?: AgentLoopLike | undefined
  readonly gatherAskContext?:
    | (() =>
        | { text: string; sources: { name: string }[] }
        | Promise<{ text: string; sources: { name: string }[] }>)
    | undefined
  readonly listCommitments: () => IpcResult<Commitment[]>
  /** Direct owner commitment actions: the owner's own clicks, no proposal. */
  readonly ownerCommitments?:
    | {
        readonly add: (text: string) => IpcResult<Commitment>
        readonly edit: (input: { id: string; text: string }) => IpcResult<Commitment>
        readonly setStatus: (input: {
          id: string
          status: 'done' | 'dismissed'
        }) => IpcResult<Commitment>
        readonly reopen: (id: string) => IpcResult<Commitment>
      }
    | undefined
  /** Today's key commitment read model and its tracked check toggle. */
  readonly keyCommitment?:
    | {
        readonly read: (mode: KeyCommitmentMode) => Promise<KeyCommitment>
        readonly toggleCheck: (
          input: KeyCommitmentCheckRequest,
          isActionCurrent: () => boolean,
        ) => SavedCalendarCheck | null | Promise<SavedCalendarCheck | null>
      }
    | undefined
  readonly database?: DatabaseHandle | undefined
  readonly memory?: MemoryGate | undefined
  readonly readStore?: StoreReader | undefined
  readonly mailEnv?: NodeJS.ProcessEnv | undefined
  readonly confirm?:
    | ((action: { action: string; params: Readonly<Record<string, string>> }) => Promise<boolean>)
    | undefined
  readonly updater: Updater
  readonly mail?: MailService | undefined
  readonly openExternal: (url: string) => Promise<void>
  readonly pickMailFolder?: (() => Promise<string | null>) | undefined
  readonly listPlugins?: (() => PluginSummary[]) | undefined
  readonly runPlugin?: ((pluginId: string) => PluginRunResult) | undefined
  readonly listMarketplace?: (() => MarketplaceEntry[]) | undefined
  readonly installMarketplacePlugin?:
    | ((pluginId: string, version?: string) => MarketplaceEntry[])
    | undefined
  readonly setPluginEnabled?:
    | ((pluginId: string, enabled: boolean) => MarketplaceEntry[])
    | undefined
  readonly studio?: StudioStore | undefined
  readonly onboarding?: OnboardingLog | undefined
  readonly saveOnboardingExport?: SaveOnboardingExport | undefined
  /** Writes the activity CSV where the user chooses; main owns the dialog. */
  readonly saveActivityExport?: SaveActivityExport | undefined
  /** Recording seam for tests; production derives the recorder from `database`. */
  readonly activity?: ActivityRecorder | undefined
  /** Reviewed memory capture hook: receives the owner question text only. */
  readonly onOwnerTurn?: ((ownerQuestion: string) => void | Promise<unknown>) | undefined
}

export interface ListInboxInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly listInbox: () => InboxItem[]
}

/** Pure handler for `inbox:list`: same trust-then-validate order as the version call. */
export const handleListInbox = (input: ListInboxInput): InboxListResult => {
  const { senderUrl, payload, navigationTargets, listInbox } = input

  if (!senderUrl || !isAllowedNavigationTarget(senderUrl, navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }

  const request = inboxListRequestSchema.safeParse(payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }

  return { ok: true, data: listInbox() }
}

/** Trust and validate before reading bounded, metadata-only model call rows. */
export const handleLedgerList = (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly database?: Pick<DatabaseHandle, 'sqlite'> | undefined
}): LedgerListResult => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const request = ledgerListRequestSchema.safeParse(input.payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!input.database) return failure('INTERNAL', 'The ledger is unavailable.')
  return {
    ok: true,
    data: ledgerEntrySchema.array().parse(listModelCalls(input.database, request.data)),
  }
}

/** Trust and validate before reading one call's stored text. */
export const handleLedgerDetail = (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly database?: Pick<DatabaseHandle, 'sqlite'> | undefined
}): LedgerDetailResult => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const request = ledgerDetailRequestSchema.safeParse(input.payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!input.database) return failure('INTERNAL', 'The ledger is unavailable.')
  const row = modelCallDetail(input.database, request.data.id)
  if (!row) return failure('LEDGER_NOT_FOUND', 'That model call is no longer recorded.')
  return { ok: true, data: ledgerDetailSchema.parse(row) }
}

/** Trust and validate before clearing finished calls; the count is what went. */
export const handleLedgerClear = (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly database?: Pick<DatabaseHandle, 'sqlite'> | undefined
}): LedgerClearResult => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!ledgerClearRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!input.database) return failure('INTERNAL', 'The ledger is unavailable.')
  return { ok: true, data: { cleared: clearModelCalls(input.database) } }
}

export interface ActivityListInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly database?: Pick<DatabaseHandle, 'sqlite'> | undefined
}

/** Trust and validate before reading one bounded page of the activity trail. */
export const handleActivityList = (input: ActivityListInput): ActivityListResult => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const request = activityListRequestSchema.safeParse(input.payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!input.database) return failure('INTERNAL', 'The activity trail is unavailable.')
  return {
    ok: true,
    data: activityListDataSchema.parse(listActivity(input.database.sqlite, request.data)),
  }
}

export interface ActivityExportOutcome {
  readonly saved: boolean
  readonly path?: string
}

/** Main owns the save dialog and the file write; the renderer only sees the outcome. */
export type SaveActivityExport = (csv: string) => Promise<ActivityExportOutcome>

export interface ActivityExportInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly database?: Pick<DatabaseHandle, 'sqlite'> | undefined
  readonly saveExport?: SaveActivityExport | undefined
}

/**
 * Handler for `activity:export`: trust, validate, build the fixed-column CSV
 * from the same trail the screen lists, then let main write it where the user
 * chooses. A cancelled dialog saved nothing; a failed write is a typed error.
 */
export const handleActivityExport = async (
  input: ActivityExportInput,
): Promise<ActivityExportResult> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const request = activityExportRequestSchema.safeParse(input.payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!input.database) return failure('INTERNAL', 'The activity trail is unavailable.')
  if (!input.saveExport) return failure('INTERNAL', 'The export destination is unavailable.')
  try {
    const rows = listActivityForExport(input.database.sqlite, request.data ?? {})
    const csv = buildActivityCsv(rows)
    const outcome = await input.saveExport(csv)
    return { ok: true, data: { ...outcome, count: rows.length } }
  } catch {
    return failure('INTERNAL', 'The activity trail could not be saved.')
  }
}

export interface SettingsListInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly database?: Pick<DatabaseHandle, 'orm'> | undefined
  readonly secrets: Pick<SecretStore, 'has'>
}

/** Trust and validate, then read every setting with its effective value. */
export const handleSettingsList = (input: SettingsListInput): SettingsListResult => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!settingsListRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!input.database) return failure('INTERNAL', 'Settings are unavailable.')
  return { ok: true, data: listSettingEntries(input.database, input.secrets) }
}

export interface SettingsSetInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly database?: Pick<DatabaseHandle, 'orm'> | undefined
  readonly activity?: ActivityRecorder | undefined
}

/** Trust and validate, then store one value; the next read sees it at once. */
export const handleSettingsSet = (input: SettingsSetInput): SettingsSetResult => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const request = settingsSetRequestSchema.safeParse(input.payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!SETTINGS_IN_EFFECT.has(request.data.key)) {
    return failure('INVALID_PAYLOAD', `${request.data.key} is not used by this build.`)
  }
  if (!input.database) return failure('INTERNAL', 'Settings are unavailable.')
  const write = setSettingEntry(input.database, request.data.key, request.data.value)
  if (!write.ok) return failure('INVALID_PAYLOAD', write.message)
  // Key name and outcome only: a value (above all llm_base or a secret value) is never recorded.
  recordSafely(input.activity, {
    kind: 'Settings',
    action: 'set',
    target: request.data.key,
    status: 'saved',
    detailCode: write.entry.kind,
  })
  return { ok: true, data: write.entry }
}

export interface AiReadinessInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly database?: Pick<DatabaseHandle, 'orm'> | undefined
  readonly secrets: Pick<SecretStore, 'get'>
}

/** Trust and validate, then report whether a model call could be made. */
export const handleAiReadiness = (input: AiReadinessInput): AiReadinessResult => {
  const { senderUrl, payload, navigationTargets, database, secrets } = input
  if (!senderUrl || !isAllowedNavigationTarget(senderUrl, navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!aiReadinessRequestSchema.safeParse(payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!database) return failure('INTERNAL', 'The AI connection is unavailable.')
  const status = readModelReadiness({
    getSetting: (key) => getSetting(database, key),
    getSecret: (name) => secrets.get(name),
  })
  return { ok: true, data: { status } }
}

export interface DataSourceInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly dataSource: DataSourceApi
}

const trustedDataSource = (input: DataSourceInput): IpcError | null => {
  const { senderUrl, navigationTargets } = input
  if (!senderUrl || !isAllowedNavigationTarget(senderUrl, navigationTargets)) {
    return { code: 'UNTRUSTED_SENDER', message: 'The request did not come from the app renderer.' }
  }
  return null
}

/** Pure handler for `data-source:get`: the current folder and whether it is the default. */
export const handleGetDataSource = (input: DataSourceInput): DataSourceGetResult => {
  const untrusted = trustedDataSource(input)
  if (untrusted) {
    return { ok: false, error: untrusted }
  }

  const request = dataSourceGetRequestSchema.safeParse(input.payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }

  return { ok: true, data: input.dataSource.get() }
}

/** Pure handler for `data-source:set`: null stores the app default. */
export const handleSetDataSource = (input: DataSourceInput): DataSourceSetResult => {
  const untrusted = trustedDataSource(input)
  if (untrusted) {
    return { ok: false, error: untrusted }
  }

  const request = dataSourceSetRequestSchema.safeParse(input.payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }

  return { ok: true, data: input.dataSource.set(request.data.path) }
}

/** Pure handler for `data-source:pick`: resolves null when the dialog is cancelled. */
export const handlePickDataSource = async (
  input: DataSourceInput,
): Promise<DataSourcePickResult> => {
  const untrusted = trustedDataSource(input)
  if (untrusted) {
    return { ok: false, error: untrusted }
  }

  const request = dataSourcePickRequestSchema.safeParse(input.payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }

  return { ok: true, data: { path: await input.dataSource.pick() } }
}

/** Pure handler for `data-source:check`: inspects the folder without writing to it. */
export const handleCheckDataSource = async (
  input: DataSourceInput,
): Promise<DataSourceCheckResult> => {
  const untrusted = trustedDataSource(input)
  if (untrusted) {
    return { ok: false, error: untrusted }
  }

  const request = dataSourceCheckRequestSchema.safeParse(input.payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }

  return {
    ok: true,
    data: dataSourceCheckSchema.parse(await input.dataSource.check(request.data.path)),
  }
}

const SECRET_STORAGE_UNAVAILABLE_MESSAGE = 'Secret storage is unavailable on this machine.'
const SECRET_READ_FAILED_MESSAGE = 'The saved secret could not be read from secure storage.'

/**
 * Runs a secret operation and keeps the unavailable-encryption case a typed
 * envelope with a truthful message. Other failures fall through to
 * `guardIpcHandler`, which hides implementation details.
 */
const runSecretOperation = <T>(run: () => T): IpcResult<T> => {
  try {
    return { ok: true, data: run() }
  } catch (error) {
    if (error instanceof SecretReadError) {
      return failure('INTERNAL', SECRET_READ_FAILED_MESSAGE)
    }
    if (error instanceof SecretStorageUnavailableError) {
      return failure('INTERNAL', SECRET_STORAGE_UNAVAILABLE_MESSAGE)
    }
    throw error
  }
}

export interface SetSecretInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly secrets: SecretStore
  readonly activity?: ActivityRecorder | undefined
}

/** Pure handler for `secret:set`: trust the sender, validate, then encrypt and store. */
export const handleSetSecret = (input: SetSecretInput): SecretSetResult => {
  const { senderUrl, payload, navigationTargets, secrets } = input

  if (!senderUrl || !isAllowedNavigationTarget(senderUrl, navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }

  const request = secretSetRequestSchema.safeParse(payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }

  const { name, value } = request.data
  const result = runSecretOperation(() => {
    secrets.set(name, value)
    return { name }
  })
  // The secret NAME only: never the value, a hint, or the ciphertext.
  if (result.ok)
    recordSafely(input.activity, {
      kind: 'Settings',
      action: 'secret-set',
      target: name,
      status: 'saved',
    })
  return result
}

export interface SecretNameInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly secrets: SecretStore
  readonly activity?: ActivityRecorder | undefined
}

/** Pure handler for `secret:get`. Returns a null value when the name is unknown. */
export const handleGetSecret = (input: SecretNameInput): SecretGetResult => {
  const { senderUrl, payload, navigationTargets, secrets } = input

  if (!senderUrl || !isAllowedNavigationTarget(senderUrl, navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }

  const request = secretNameRequestSchema.safeParse(payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }

  const { name } = request.data
  return runSecretOperation(() => ({ name, value: secrets.get(name) }))
}

/** Pure handler for `secret:has`: existence only, so no key value crosses the bridge. */
export const handleHasSecret = (input: SecretNameInput): SecretHasResult => {
  const { senderUrl, payload, navigationTargets, secrets } = input

  if (!senderUrl || !isAllowedNavigationTarget(senderUrl, navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }

  const request = secretNameRequestSchema.safeParse(payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }

  const { name } = request.data
  return { ok: true, data: { name, exists: secrets.has(name) } }
}

/** Pure handler for `secret:delete`. Deleting needs no encryption key. */
export const handleDeleteSecret = (input: SecretNameInput): SecretDeleteResult => {
  const { senderUrl, payload, navigationTargets, secrets } = input

  if (!senderUrl || !isAllowedNavigationTarget(senderUrl, navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }

  const request = secretNameRequestSchema.safeParse(payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }

  const { name } = request.data
  const deleted = secrets.delete(name)
  recordSafely(input.activity, {
    kind: 'Settings',
    action: 'secret-delete',
    target: name,
    status: deleted ? 'deleted' : 'not-found',
  })
  return { ok: true, data: { name, deleted } }
}

export interface ArrivalInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly database?: Pick<DatabaseHandle, 'orm'> | undefined
}

const trustedArrivalSender = (input: ArrivalInput): IpcError | null => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return { code: 'UNTRUSTED_SENDER', message: 'The request did not come from the app renderer.' }
  }
  return null
}

/** Pure handler for `arrival:get`: whether first-run Arrival is already done. */
export const handleGetArrival = (input: ArrivalInput): ArrivalGetResult => {
  const untrusted = trustedArrivalSender(input)
  if (untrusted) return { ok: false, error: untrusted }
  if (!arrivalGetRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!input.database) return failure('INTERNAL', 'Arrival state is unavailable.')
  return { ok: true, data: { completed: isArrivalCompleted(input.database) } }
}

/** Pure handler for `arrival:complete`: records that the user entered the desk. */
export const handleCompleteArrival = (input: ArrivalInput): ArrivalCompleteResult => {
  const untrusted = trustedArrivalSender(input)
  if (untrusted) return { ok: false, error: untrusted }
  const request = arrivalCompleteRequestSchema.safeParse(input.payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!input.database) return failure('INTERNAL', 'Arrival state is unavailable.')
  input.database.orm.transaction((orm) => {
    const transaction = { orm }
    ensureFirstRunProfile(transaction)
    markArrivalCompleted(transaction)
  })
  return { ok: true, data: { completed: true } }
}

export const handleLocalProfile = (
  input: ArrivalInput & { readonly operation: 'get' | 'save' },
): LocalProfileResult => {
  const untrusted = trustedArrivalSender(input)
  if (untrusted) return { ok: false, error: untrusted }
  if (!input.database) return failure('INTERNAL', 'The local desk profile is unavailable.')
  if (input.operation === 'get') {
    if (!localProfileGetRequestSchema.safeParse(input.payload).success)
      return failure('INVALID_PAYLOAD', 'The profile request is not valid.')
    return { ok: true, data: readLocalProfile(input.database) }
  }
  const parsed = localProfileSchema.safeParse(input.payload)
  if (!parsed.success)
    return failure(
      'INVALID_PAYLOAD',
      'Use a short desk name without line breaks or control characters.',
    )
  return { ok: true, data: saveLocalProfile(input.database, parsed.data) }
}

export interface SampleDeskInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly sampleDesk?: SampleDeskApi | undefined
}

const trustedSampleSender = (input: SampleDeskInput): IpcError | null => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return { code: 'UNTRUSTED_SENDER', message: 'The request did not come from the app renderer.' }
  }
  return null
}

/** Pure handler for `sample-desk:use`: writes the labelled sample once and selects it. */
export const handleUseSampleDesk = (input: SampleDeskInput): SampleDeskUseResult => {
  const untrusted = trustedSampleSender(input)
  if (untrusted) return { ok: false, error: untrusted }
  if (!sampleDeskUseRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!input.sampleDesk) return failure('INTERNAL', 'The sample desk is unavailable.')
  return { ok: true, data: input.sampleDesk.use() }
}

/** Pure handler for `sample-desk:clear`: removes seeded rows; a no-op when inactive. */
export const handleClearSampleDesk = (input: SampleDeskInput): SampleDeskClearResult => {
  const untrusted = trustedSampleSender(input)
  if (untrusted) return { ok: false, error: untrusted }
  if (!sampleDeskClearRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!input.sampleDesk) return failure('INTERNAL', 'The sample desk is unavailable.')
  return { ok: true, data: input.sampleDesk.clear() }
}

export interface OnboardingExportOutcome {
  readonly saved: boolean
  readonly path?: string
}

/** Main owns the save dialog and the file write; the renderer only sees the outcome. */
export type SaveOnboardingExport = (json: string) => Promise<OnboardingExportOutcome>

export interface OnboardingInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly onboarding?: OnboardingLog | undefined
  readonly saveExport?: SaveOnboardingExport | undefined
}

const trustedOnboardingSender = (input: OnboardingInput): IpcError | null => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return { code: 'UNTRUSTED_SENDER', message: 'The request did not come from the app renderer.' }
  }
  return null
}

/**
 * Pure handler for `onboarding:record`: trust, validate the closed event shape,
 * then let the store sanitize and write it. The renderer never supplies a
 * session id, a timestamp or a step.
 */
export const handleOnboardingRecord = (input: OnboardingInput): OnboardingRecordResult => {
  const untrusted = trustedOnboardingSender(input)
  if (untrusted) return { ok: false, error: untrusted }
  const request = onboardingRecordRequestSchema.safeParse(input.payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The onboarding event is not valid.')
  }
  if (!input.onboarding)
    return failure('ONBOARDING_UNAVAILABLE', 'The onboarding log is unavailable.')
  return { ok: true, data: input.onboarding.record(request.data) }
}

/**
 * Handler for `onboarding:export`: trust, validate, serialize the local log,
 * then let main write it to the file the user chooses. A cancelled dialog is a
 * successful call that saved nothing; a failed write is a typed error.
 */
export const handleOnboardingExport = async (
  input: OnboardingInput,
): Promise<OnboardingExportResult> => {
  const untrusted = trustedOnboardingSender(input)
  if (untrusted) return { ok: false, error: untrusted }
  if (!onboardingExportRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!input.onboarding)
    return failure('ONBOARDING_UNAVAILABLE', 'The onboarding log is unavailable.')
  if (!input.saveExport) return failure('INTERNAL', 'The export destination is unavailable.')
  const document = input.onboarding.export()
  try {
    const outcome = await input.saveExport(document.json)
    return { ok: true, data: { ...outcome, count: document.count } }
  } catch {
    return failure('INTERNAL', 'The onboarding log could not be saved.')
  }
}

const MODEL_ERROR_CODES: Record<ModelErrorKind, IpcErrorCode> = {
  'not-configured': 'MODEL_NOT_CONFIGURED',
  timeout: 'MODEL_TIMEOUT',
  unauthorized: 'MODEL_UNAUTHORIZED',
  'rate-limited': 'MODEL_RATE_LIMITED',
  'invalid-response': 'MODEL_INVALID_RESPONSE',
  network: 'MODEL_NETWORK',
  'provider-error': 'MODEL_PROVIDER_ERROR',
}

/**
 * Which control a failure points at, where the kind alone settles it. The
 * model-not-found and bad-URL cases carry their own field from the shared
 * classifier; a missing key or URL, a timeout, a rate limit and a provider
 * fault stay unclassified and are shown beside the form.
 */
const MODEL_ERROR_FIELDS: Partial<Record<ModelErrorKind, IpcError['field']>> = {
  unauthorized: 'key',
}

export interface ModelChatInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly model: ModelClient
}

/** Pure handler for `model:chat`: trust the sender, validate, then call the model. */
export const handleModelChat = async (input: ModelChatInput): Promise<ModelChatResult> => {
  const { senderUrl, payload, navigationTargets, model } = input

  if (!senderUrl || !isAllowedNavigationTarget(senderUrl, navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }

  const request = modelChatRequestSchema.safeParse(payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }

  const outcome = await model.chat(request.data)
  if (!outcome.ok) {
    return failure(
      MODEL_ERROR_CODES[outcome.error.kind],
      outcome.error.message,
      outcome.error.field ?? MODEL_ERROR_FIELDS[outcome.error.kind],
    )
  }
  return { ok: true, data: outcome.data }
}

export interface WorkbookReadOptions {
  /** The channel only inspects: the desk brief is the one reader that captures a baseline. */
  readonly readOnly: true
}

export interface WorkbookDeltaInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly readWorkbookDelta: (
    options: WorkbookReadOptions,
  ) => WorkbookDeltaResult | Promise<WorkbookDeltaResult>
  readonly activity?: ActivityRecorder | undefined
  /** Display name only (a basename main resolved); never a path. */
  readonly workbookName?: string | undefined
}

/** Trust and validate before touching the local workbook. */
export const handleWorkbookDelta = async (
  input: WorkbookDeltaInput,
): Promise<WorkbookDeltaIpcResult> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!workbookDeltaRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  try {
    // An inspection must never advance the baseline the opening brief is meant to show.
    const data = workbookDeltaResultSchema.parse(await input.readWorkbookDelta({ readOnly: true }))
    // File name and counts only; cell values never reach the trail.
    recordSafely(input.activity, {
      kind: 'File',
      action: 'read',
      target: input.workbookName ?? 'workbook',
      status: data.status,
      detailCode: `added=${data.delta.added.length},removed=${data.delta.removed.length},changed=${data.delta.changed.length}`,
      routine: true,
    })
    return { ok: true, data }
  } catch (error) {
    if (!(error instanceof WorkbookDeltaError)) throw error
    recordSafely(input.activity, {
      kind: 'File',
      action: 'read',
      target: input.workbookName ?? 'workbook',
      status: 'failed',
      detailCode: error.code,
      routine: true,
    })
    return workbookFailure(error)
  }
}

/** The typed envelope for a workbook refusal; a mapping refusal keeps its plain reason. */
const workbookFailure = (error: WorkbookDeltaError) => {
  const codes = {
    no_data_source: 'WORKBOOK_NO_DATA_SOURCE',
    file_missing: 'WORKBOOK_FILE_MISSING',
    invalid_csv: 'WORKBOOK_INVALID',
    file_too_large: 'WORKBOOK_INVALID',
    worker_failed: 'WORKBOOK_READ_FAILED',
    source_changed: 'WORKBOOK_READ_FAILED',
    paused: 'WORKBOOK_READ_FAILED',
    mapping_invalid: 'WORKBOOK_INVALID',
  } as const
  const messages = {
    no_data_source: 'No data source is set.',
    file_missing: 'Workbook file not found.',
    invalid_csv: 'The workbook could not be read.',
    file_too_large: 'The workbook is too large.',
    worker_failed: 'The workbook reader did not finish.',
    source_changed: SOURCE_CHANGED_MESSAGE,
    paused: WORKBOOK_PAUSED_MESSAGE,
    mapping_invalid: error.message,
  } as const
  return failure(codes[error.code], messages[error.code])
}

/** Trust and validate before the bounded, snapshot-free workbook preview. */
export const handleWorkbookPreview = async (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly previewWorkbook: (sheet?: string | undefined) => Promise<WorkbookPreviewData>
}): Promise<WorkbookPreviewResult> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const parsed = workbookPreviewRequestSchema.safeParse(input.payload)
  if (!parsed.success) return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  try {
    return {
      ok: true,
      data: workbookPreviewDataSchema.parse(await input.previewWorkbook(parsed.data.sheet)),
    }
  } catch (error) {
    if (!(error instanceof WorkbookDeltaError)) throw error
    return workbookFailure(error)
  }
}

/** Trust and validate before main opens the workbook file dialog. The renderer never names a path. */
export const handleWorkbookPickFile = async (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly pickFile: () => Promise<WorkbookPickFileData>
}): Promise<WorkbookPickFileResult> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!workbookPickFileRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  try {
    return { ok: true, data: workbookPickFileDataSchema.parse(await input.pickFile()) }
  } catch (error) {
    if (!(error instanceof WorkbookDeltaError)) throw error
    return workbookFailure(error)
  }
}

/**
 * Trust and validate before saving the sales mapping. A refused mapping
 * (missing role column, text amount) answers WORKBOOK_INVALID with the plain
 * reason and persists nothing; a saved mapping answers the fresh preview.
 */
export const handleWorkbookSetMapping = async (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly setMapping: (
    mapping: WorkbookMapping,
  ) => Promise<{ ok: true } | { ok: false; reason: string }>
  readonly previewWorkbook: (sheet?: string | undefined) => Promise<WorkbookPreviewData>
}): Promise<WorkbookSetMappingResult> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const parsed = workbookSetMappingRequestSchema.safeParse(input.payload)
  if (!parsed.success) return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  try {
    const saved = await input.setMapping(parsed.data)
    if (!saved.ok) return failure('WORKBOOK_INVALID', saved.reason)
    return {
      ok: true,
      data: workbookPreviewDataSchema.parse(
        await input.previewWorkbook(parsed.data.sheet ?? undefined),
      ),
    }
  } catch (error) {
    if (!(error instanceof WorkbookDeltaError)) throw error
    return workbookFailure(error)
  }
}

/** Trust and validate before forgetting the sales mapping (back to legacy). */
export const handleWorkbookClearMapping = async (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly clearMapping: () => Promise<WorkbookPreviewData>
}): Promise<WorkbookClearMappingResult> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!workbookClearMappingRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  try {
    return { ok: true, data: workbookPreviewDataSchema.parse(await input.clearMapping()) }
  } catch (error) {
    if (!(error instanceof WorkbookDeltaError)) throw error
    return workbookFailure(error)
  }
}

export const handleBriefRequest = async (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly readBrief: () => Brief | Promise<Brief>
}): Promise<BriefIpcResult> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!briefGetRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  try {
    return { ok: true, data: briefSchema.parse(await input.readBrief()) }
  } catch (error) {
    if (error instanceof InboxUnavailableError)
      return failure('INBOX_UNAVAILABLE', 'The inbox store could not be read.')
    throw error
  }
}

/**
 * Trust and validate before requesting a brief narrative.
 *
 * A failed narrative is retryable and must not displace the deterministic brief.
 */
export const handleBriefNarrativeRequest = async (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly readBriefNarrative: (
    generatedAt: number,
    mode?: 'owner-requested',
  ) => Promise<NonNullable<Brief['narrative']>>
}): Promise<BriefNarrativeIpcResult> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const parsed = briefNarrativeRequestSchema.safeParse(input.payload)
  if (!parsed.success) return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  return {
    ok: true,
    data: briefNarrativeSchema.parse(
      await (parsed.data.mode
        ? input.readBriefNarrative(parsed.data.generatedAt, parsed.data.mode)
        : input.readBriefNarrative(parsed.data.generatedAt)),
    ),
  }
}

export const MEMORY_VIEW_REASON = 'show the owner the memories I hold'
export const MEMORY_CORRECTION_REASON = 'the owner corrected this memory'
export const MEMORY_FORGET_REASON = 'the owner asked me to forget this memory'
export type MemoryOp = 'list' | 'correct' | 'forget'
const MEMORY_CODES: Record<string, IpcErrorCode> = {
  NOT_FOUND: 'MEMORY_NOT_FOUND',
  NOT_ACTIVE: 'MEMORY_NOT_ACTIVE',
  DUPLICATE: 'MEMORY_DUPLICATE',
  STORAGE_ERROR: 'MEMORY_UNAVAILABLE',
}
const memoryEntry = (row: MemoryRecord | readonly MemoryRecord[]): MemoryEntry =>
  memoryEntrySchema.parse(row)
const memoryFailure = (result: Extract<MemoryResult, { ok: false }>) =>
  failure(MEMORY_CODES[result.error.code] ?? 'INTERNAL', result.error.message)

/** The only memory IPC surface: `list` reads as the renderer; correct/forget run as the user. */
export const handleMemoryRequest = (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly memory?: MemoryGate | undefined
  readonly op: MemoryOp
}): IpcResult<MemoryEntry | MemoryEntry[]> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets))
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  const memory = input.memory
  if (!memory) return failure('MEMORY_UNAVAILABLE', 'Memory is unavailable.')
  const invalid = () => failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  if (input.op === 'list') {
    const parsed = memoryListRequestSchema.safeParse(input.payload)
    if (!parsed.success) return invalid()
    const { query } = parsed.data
    const result = memory.request({
      op: 'recall',
      actor: 'renderer',
      reason: MEMORY_VIEW_REASON,
      ...(query === undefined ? {} : { query }),
    })
    if (!result.ok) return memoryFailure(result)
    if (!Array.isArray(result.data))
      return failure('INTERNAL', 'The app could not complete the request.')
    return { ok: true, data: result.data.map(memoryEntry) }
  }
  if (input.op === 'correct') {
    const parsed = memoryCorrectRequestSchema.safeParse(input.payload)
    if (!parsed.success) return invalid()
    const result = memory.request({
      op: 'correct',
      actor: 'user',
      reason: MEMORY_CORRECTION_REASON,
      id: parsed.data.id,
      content: parsed.data.content,
    })
    return result.ok ? { ok: true, data: memoryEntry(result.data) } : memoryFailure(result)
  }
  const parsed = memoryForgetRequestSchema.safeParse(input.payload)
  if (!parsed.success) return invalid()
  const result = memory.request({
    op: 'forget',
    actor: 'user',
    reason: MEMORY_FORGET_REASON,
    id: parsed.data.id,
  })
  return result.ok ? { ok: true, data: memoryEntry(result.data) } : memoryFailure(result)
}

/** Trust and validate before reading the connected calendar. */
export const handleCalendarViewRequest = async (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly readCalendarView: () => Promise<CalendarView>
  readonly activity?: ActivityRecorder | undefined
  /** Display name only (a basename main resolved); never a path. */
  readonly calendarName?: (() => string | undefined) | undefined
}): Promise<CalendarViewResult> => {
  const calendarTarget = (): string => input.calendarName?.() ?? 'calendar'
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!calendarViewRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  try {
    const data = calendarViewSchema.parse(await input.readCalendarView())
    // Event count only; event text never reaches the trail.
    recordSafely(input.activity, {
      kind: 'File',
      action: 'read',
      target: calendarTarget(),
      status: data.connected ? 'ok' : 'not-connected',
      detailCode: `events=${data.events.length}`,
      routine: true,
    })
    return { ok: true, data }
  } catch (error) {
    if (!(error instanceof CalendarFileError)) throw error
    recordSafely(input.activity, {
      kind: 'File',
      action: 'read',
      target: calendarTarget(),
      status: 'failed',
      detailCode: 'calendar-unavailable',
      routine: true,
    })
    return failure('CALENDAR_UNAVAILABLE', error.message)
  }
}

/** Trust and validate before main opens the calendar file dialog. */
export const handleCalendarPickFile = async (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly pickFile: () => Promise<CalendarPickFileData>
}): Promise<CalendarPickFileResult> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!calendarPickFileRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  try {
    return { ok: true, data: calendarPickFileDataSchema.parse(await input.pickFile()) }
  } catch (error) {
    if (!(error instanceof CalendarFileError)) throw error
    return failure('CALENDAR_FILE_INVALID', error.message)
  }
}

/** Trust and validate before forgetting the connected calendar file. */
export const handleCalendarDisconnect = async (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly disconnect: () => Promise<CalendarView>
}): Promise<CalendarDisconnectResult> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!calendarDisconnectRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  return { ok: true, data: calendarViewSchema.parse(await input.disconnect()) }
}

/** Trust and validate before reading any local source for the combined view. */
export const handleWorkViewRequest = async (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly readWorkView: () => Promise<WorkView>
}): Promise<WorkViewIpcResult> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!workViewGetRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  return { ok: true, data: workViewSchema.parse(await input.readWorkView()) }
}

/** Trust and validate before answering the bounded freshness rows. */
export const handleSourcesFreshness = (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly sources: SourceWatchLike
}): SourcesFreshnessResult => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!sourcesFreshnessRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  return { ok: true, data: sourcesFreshnessSchema.parse(input.sources.snapshot()) }
}

/** Trust and validate before forcing one source to re-read now. */
export const handleSourcesReadNow = async (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly sources: SourceWatchLike
}): Promise<SourcesReadNowResult> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const request = sourceReadNowRequestSchema.safeParse(input.payload)
  if (!request.success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  await input.sources.pollSource(request.data.source)
  return { ok: true, data: sourcesFreshnessSchema.parse(input.sources.snapshot()) }
}

/** Trust and validate before answering the loop status. */
export const handleLoopStatus = (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly agentLoop?: AgentLoopLike | undefined
}): LoopStatusResult => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!loopStatusRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!input.agentLoop) return failure('INTERNAL', 'The agent loop is unavailable.')
  return { ok: true, data: loopStatusSchema.parse(input.agentLoop.status()) }
}

/** Trust and validate before starting one pass; started is false while one runs. */
export const handleLoopRunNow = (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly agentLoop?: AgentLoopLike | undefined
}): LoopRunNowResult => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!loopRunNowRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  if (!input.agentLoop) return failure('INTERNAL', 'The agent loop is unavailable.')
  return { ok: true, data: loopRunNowDataSchema.parse({ started: input.agentLoop.runNow() }) }
}

/** Trust and validate before reading the commitments. */
export const handleCommitmentListRequest = (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly listCommitments: () => IpcResult<Commitment[]>
}): CommitmentListResult => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  if (!commitmentListRequestSchema.safeParse(input.payload).success) {
    return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  }
  return input.listCommitments()
}

type OwnerCommitmentOp = 'add' | 'edit' | 'set-status' | 'reopen'

/**
 * Trust and validate before a direct owner commitment action. These run as
 * the owner (their own click on the Desk card), never through the agent
 * proposal path, so no approval card is involved.
 */
export const handleOwnerCommitmentRequest = (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly op: OwnerCommitmentOp
  readonly actions?: IpcHandlerOptions['ownerCommitments']
  readonly activity?: ActivityRecorder | undefined
}): IpcResult<Commitment> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const actions = input.actions
  if (!actions) return failure('INTERNAL', 'Commitment actions are unavailable.')
  const invalid = () => failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  let result: IpcResult<Commitment>
  let actionName: string
  if (input.op === 'add') {
    const parsed = commitmentAddRequestSchema.safeParse(input.payload)
    if (!parsed.success) return invalid()
    result = actions.add(parsed.data.text)
    actionName = 'commitment-add'
  } else if (input.op === 'edit') {
    const parsed = commitmentEditRequestSchema.safeParse(input.payload)
    if (!parsed.success) return invalid()
    result = actions.edit(parsed.data)
    actionName = 'commitment-edit'
  } else if (input.op === 'set-status') {
    const parsed = commitmentSetStatusRequestSchema.safeParse(input.payload)
    if (!parsed.success) return invalid()
    result = actions.setStatus(parsed.data)
    actionName = parsed.data.status === 'done' ? 'commitment-done' : 'commitment-set-aside'
  } else {
    const parsed = commitmentReopenRequestSchema.safeParse(input.payload)
    if (!parsed.success) return invalid()
    result = actions.reopen(parsed.data.id)
    actionName = 'commitment-reopen'
  }
  // After the write succeeds, with the commitment id and kind only: the text
  // never reaches the trail, and a recorder failure cannot fail the action.
  if (result.ok) {
    recordSafely(input.activity, {
      kind: 'Decision',
      action: actionName,
      target: result.data.id,
      status: 'ok',
      detailCode: result.data.status,
    })
  }
  return result
}

/** Trust and validate before reading today's key commitment card model. */
export const handleKeyCommitmentRequest = async (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly keyCommitment?: IpcHandlerOptions['keyCommitment']
}): Promise<KeyCommitmentGetResult> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const parsed = keyCommitmentGetRequestSchema.safeParse(input.payload)
  if (!parsed.success) return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  if (!input.keyCommitment) return failure('INTERNAL', 'The key commitment is unavailable.')
  try {
    return {
      ok: true,
      data: keyCommitmentSchema.parse(await input.keyCommitment.read(parsed.data.mode ?? 'ensure')),
    }
  } catch (error) {
    if (!(error instanceof CalendarFileError)) throw error
    return failure('CALENDAR_UNAVAILABLE', error.message)
  }
}

export const handleKeyCommitmentCheckRequest = async (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly keyCommitment?: IpcHandlerOptions['keyCommitment']
  readonly activity?: ActivityRecorder | undefined
  readonly isActionCurrent: () => boolean
}): Promise<KeyCommitmentCheckResult> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const parsed = keyCommitmentCheckRequestSchema.safeParse(input.payload)
  if (!parsed.success) return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  if (!input.keyCommitment) return failure('INTERNAL', 'The key commitment is unavailable.')
  const inactiveAction = () => failure('LOCKED', 'Open the current Desk to change Calendar prep.')
  if (!input.isActionCurrent()) return inactiveAction()
  let matched: SavedCalendarCheck | null
  try {
    matched = await input.keyCommitment.toggleCheck(parsed.data, input.isActionCurrent)
  } catch (error) {
    if (!input.isActionCurrent()) return inactiveAction()
    if (!(error instanceof CalendarFileError)) throw error
    return failure('CALENDAR_UNAVAILABLE', error.message)
  }
  if (!matched) {
    if (!input.isActionCurrent()) return inactiveAction()
    return failure(
      'CALENDAR_UNAVAILABLE',
      'Calendar prep changed or is unavailable. Review the current steps and try again.',
    )
  }
  recordSafely(input.activity, {
    kind: 'Decision',
    action: 'commitment-check',
    ...calendarCheckReceipt(matched.eventId, matched.idx),
    status: parsed.data.checked ? 'checked' : 'unchecked',
  })
  return { ok: true, data: { saved: true } }
}

type UpdateAction =
  | 'state'
  | 'check'
  | 'download'
  | 'install'
  | 'get-channel'
  | 'set-channel'
  | 'get-feed'
  | 'rollback'

const UPDATE_MESSAGES: Record<UpdateErrorCode, string> = {
  UPDATE_NOT_CONFIGURED: 'Updates are not configured in this build.',
  UPDATE_FEED_INSECURE: 'The update feed must use HTTPS.',
  UPDATE_IN_PROGRESS: 'An update operation is already in progress.',
  NO_UPDATE_AVAILABLE: 'There is no update to download.',
  NO_UPDATE_DOWNLOADED: 'There is no downloaded update to install.',
  UPDATE_CHECK_FAILED: 'The update check failed.',
  UPDATE_DOWNLOAD_FAILED: 'The update download failed.',
  UPDATE_INSTALL_UNSUPPORTED: 'Installing updates is not supported on this build yet.',
  NO_ROLLBACK_AVAILABLE: 'There is no previous version to roll back to.',
  ROLLBACK_FAILED: 'The rollback failed. The current version keeps running.',
}

export const handleUpdaterRequest = async (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly updater: Updater
  readonly action: UpdateAction
}) => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  try {
    if (input.action === 'set-channel') {
      const parsed = updateSetChannelRequestSchema.safeParse(input.payload)
      if (!parsed.success) return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
      return { ok: true as const, data: { channel: input.updater.setChannel(parsed.data.channel) } }
    }
    if (!updateRequestSchema.safeParse(input.payload).success) {
      return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
    }
    switch (input.action) {
      case 'state':
        return { ok: true as const, data: updateStateSchema.parse(input.updater.getState()) }
      case 'check':
        return { ok: true as const, data: updateStateSchema.parse(await input.updater.check()) }
      case 'download':
        return { ok: true as const, data: updateStateSchema.parse(await input.updater.download()) }
      case 'install':
        input.updater.install()
        return { ok: true as const, data: updateStateSchema.parse(input.updater.getState()) }
      case 'get-channel':
        return { ok: true as const, data: { channel: input.updater.getChannel() } }
      case 'get-feed':
        return { ok: true as const, data: updateFeedSchema.parse(input.updater.getFeed()) }
      case 'rollback':
        return { ok: true as const, data: updateStateSchema.parse(await input.updater.rollback()) }
    }
  } catch (error) {
    if (!(error instanceof UpdaterError)) throw error
    return failure(error.code, UPDATE_MESSAGES[error.code])
  }
}

export type MailAction =
  | 'get-state'
  | 'set-folder'
  | 'pick-folder'
  | 'poll'
  | 'mark-handled'
  | 'connect'
  | 'download-flow'

export interface MailInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly mail: MailService
  readonly pickMailFolder: () => Promise<string | null>
  readonly action: MailAction
}

/** The folder error as the envelope's typed code, never an OS error string. */
const mailFailure = (error: MailFolderError): { ok: false; error: IpcError } =>
  failure(
    error.code === 'invalid_path'
      ? 'MAIL_FOLDER_INVALID'
      : error.code === 'not_found' || error.code === 'not_a_directory'
        ? 'MAIL_FOLDER_MISSING'
        : 'MAIL_FOLDER_UNREADABLE',
    error.message || MAIL_FOLDER_MESSAGES[error.code],
  )

/**
 * The mail surface's one handler: trust the sender, validate the payload, then
 * run the named operation. The renderer never sends a path it chose for a
 * read, and never chooses a setup URL.
 */
export const handleMailRequest = async (
  input: MailInput,
): Promise<
  | MailGetStateResult
  | MailSetFolderResult
  | MailPollResult
  | MailMarkHandledResult
  | MailConnectResult
  | MailDownloadFlowResult
> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  try {
    switch (input.action) {
      case 'get-state': {
        if (!mailGetStateRequestSchema.safeParse(input.payload).success)
          return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
        return { ok: true, data: input.mail.getState() }
      }
      case 'set-folder': {
        const request = mailSetFolderRequestSchema.safeParse(input.payload)
        if (!request.success) return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
        return { ok: true, data: await input.mail.setFolder(request.data.path) }
      }
      case 'pick-folder': {
        if (!mailGetStateRequestSchema.safeParse(input.payload).success)
          return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
        const picked = await input.pickMailFolder()
        if (picked === null) return { ok: true, data: input.mail.getState() }
        return { ok: true, data: await input.mail.setFolder(picked) }
      }
      case 'poll': {
        if (!mailPollRequestSchema.safeParse(input.payload).success)
          return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
        return { ok: true, data: await input.mail.poll() }
      }
      case 'mark-handled': {
        const request = mailMarkHandledRequestSchema.safeParse(input.payload)
        if (!request.success) return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
        if (!input.mail.markHandled(request.data.itemId))
          return failure('MAIL_ITEM_NOT_FOUND', 'That inbox item is no longer waiting.')
        return { ok: true, data: { handled: true } }
      }
      case 'connect': {
        if (!mailConnectRequestSchema.safeParse(input.payload).success)
          return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
        return { ok: true, data: await input.mail.connect() }
      }
      case 'download-flow': {
        if (!mailDownloadFlowRequestSchema.safeParse(input.payload).success)
          return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
        return { ok: true, data: await input.mail.downloadFlow() }
      }
    }
  } catch (error) {
    if (error instanceof MailFolderError) return mailFailure(error)
    throw error
  }
}

export interface ProviderConsoleInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly openExternal: (url: string) => Promise<void>
}

/**
 * `provider:open-console`: trust the sender, validate the id, then let main
 * resolve it against its own allow-listed map. The renderer never sends a URL.
 */
export const handleProviderConsoleRequest = async (
  input: ProviderConsoleInput,
): Promise<ProviderOpenConsoleResult> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const request = providerOpenConsoleRequestSchema.safeParse(input.payload)
  if (!request.success) return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
  return {
    ok: true,
    data: await openProviderConsole({
      providerId: request.data.providerId,
      openExternal: input.openExternal,
    }),
  }
}

export type AuthAction = 'status' | 'setup' | 'login' | 'logout'

/**
 * Auth endpoints are the only IPC allowed while locked. The passphrase is
 * validated here, hashed in main, and never returned.
 */
export const handleAuthRequest = async (input: {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  readonly auth?: AuthService | undefined
  readonly action: AuthAction
  readonly onUnlocked?: (() => void) | undefined
  readonly onLocked?: (() => void) | undefined
}): Promise<IpcResult<AuthState>> => {
  if (!input.senderUrl || !isAllowedNavigationTarget(input.senderUrl, input.navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }
  const auth = input.auth
  if (!auth) return failure('INTERNAL', 'The local profile is unavailable.')
  try {
    if (input.action === 'status') {
      if (!authStatusRequestSchema.safeParse(input.payload).success) {
        return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
      }
      return { ok: true, data: authStateSchema.parse(auth.getState()) }
    }
    if (input.action === 'logout') {
      if (!authLogoutRequestSchema.safeParse(input.payload).success) {
        return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
      }
      const state = authStateSchema.parse(auth.logout())
      input.onLocked?.()
      return { ok: true, data: state }
    }
    const parsed =
      input.action === 'setup'
        ? authSetupRequestSchema.safeParse(input.payload)
        : authLoginRequestSchema.safeParse(input.payload)
    if (!parsed.success) {
      return failure('INVALID_PAYLOAD', 'The request payload is not valid.')
    }
    const state =
      input.action === 'setup'
        ? authStateSchema.parse(await auth.setup(parsed.data.passphrase))
        : authStateSchema.parse(await auth.login(parsed.data.passphrase))
    input.onUnlocked?.()
    return { ok: true, data: state }
  } catch (error) {
    if (error instanceof AuthError) return failure(error.code, error.message)
    throw error
  }
}

export const registerIpcHandlers = (ipcMain: IpcMain, options: IpcHandlerOptions): void => {
  const handleLocked = (
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
  ): void => {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (options.auth && !options.auth.isUnlocked()) {
        return failure('LOCKED', 'The app is locked. Unlock your local profile to continue.')
      }
      return listener(event, ...args)
    })
  }

  const activity =
    options.activity ??
    (options.database ? createActivityRecorder({ database: options.database }) : undefined)
  const ask = createAskService({
    provider: options.model,
    navigationTargets: options.navigationTargets,
    gatherContext: options.gatherAskContext,
    database: options.database,
    confirm: options.confirm,
    memory: options.memory,
    readStore: options.readStore,
    activityRecorder: activity,
    mailEnv: options.mailEnv,
    onOwnerTurn: options.onOwnerTurn,
  })

  const authChannels: ReadonlyArray<readonly [string, AuthAction]> = [
    [IPC_CHANNELS.authStatus, 'status'],
    [IPC_CHANNELS.authSetup, 'setup'],
    [IPC_CHANNELS.authLogin, 'login'],
    [IPC_CHANNELS.authLogout, 'logout'],
  ]
  for (const [channel, action] of authChannels) {
    ipcMain.handle(channel, (event, payload: unknown) =>
      guardIpcHandlerAsync(() =>
        handleAuthRequest({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          auth: options.auth,
          action,
          onUnlocked: options.onAuthUnlocked,
          onLocked: () => {
            options.inboxCards?.retireLookReceipts()
            ask.cancelAll()
            options.onAuthLocked?.()
          },
        }),
      ),
    )
  }
  handleLocked(IPC_CHANNELS.askStart, (event, payload: unknown) =>
    guardIpcHandlerAsync(() =>
      ask.start({
        sender: event.sender,
        senderUrl: event.senderFrame === event.sender.mainFrame ? event.senderFrame.url : null,
        payload,
      }),
    ),
  )
  handleLocked(IPC_CHANNELS.askCancel, (event, payload: unknown) =>
    guardIpcHandler(() =>
      ask.cancel({
        sender: event.sender,
        senderUrl: event.senderFrame === event.sender.mainFrame ? event.senderFrame.url : null,
        payload,
      }),
    ),
  )
  handleLocked(IPC_CHANNELS.actionApprove, (event, payload: unknown) =>
    guardIpcHandlerAsync(() =>
      ask.approve({
        sender: event.sender,
        senderUrl: event.senderFrame === event.sender.mainFrame ? event.senderFrame.url : null,
        payload,
      }),
    ),
  )
  handleLocked(IPC_CHANNELS.actionDismiss, (event, payload: unknown) =>
    guardIpcHandler(() =>
      ask.dismiss({
        sender: event.sender,
        senderUrl: event.senderFrame === event.sender.mainFrame ? event.senderFrame.url : null,
        payload,
      }),
    ),
  )
  handleLocked(IPC_CHANNELS.workbookDelta, (event, payload: unknown) =>
    guardIpcHandlerAsync(() =>
      handleWorkbookDelta({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        readWorkbookDelta: options.readWorkbookDelta,
        activity,
        workbookName: options.database
          ? workbookSourceName(options.database, options.dataSource.get().path)
          : basename(workbookPath(options.dataSource.get().path)),
      }),
    ),
  )
  const workbook = options.workbook
  if (workbook) {
    handleLocked(IPC_CHANNELS.workbookPreview, (event, payload: unknown) =>
      guardIpcHandlerAsync(() =>
        handleWorkbookPreview({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          previewWorkbook: (sheet) => workbook.preview(sheet),
        }),
      ),
    )
    handleLocked(IPC_CHANNELS.workbookPickFile, (event, payload: unknown) =>
      guardIpcHandlerAsync(() =>
        handleWorkbookPickFile({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          pickFile: () => workbook.pickFile(),
        }),
      ),
    )
    handleLocked(IPC_CHANNELS.workbookSetMapping, (event, payload: unknown) =>
      guardIpcHandlerAsync(() =>
        handleWorkbookSetMapping({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          setMapping: (mapping) => workbook.setMapping(mapping),
          previewWorkbook: (sheet) => workbook.preview(sheet),
        }),
      ),
    )
    handleLocked(IPC_CHANNELS.workbookClearMapping, (event, payload: unknown) =>
      guardIpcHandlerAsync(() =>
        handleWorkbookClearMapping({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          clearMapping: () => workbook.clearMapping(),
        }),
      ),
    )
  }
  handleLocked(IPC_CHANNELS.briefGet, (event, payload: unknown) =>
    guardIpcHandlerAsync(() =>
      handleBriefRequest({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        readBrief: options.readBrief,
      }),
    ),
  )
  handleLocked(IPC_CHANNELS.briefNarrative, (event, payload: unknown) =>
    guardIpcHandlerAsync(() =>
      handleBriefNarrativeRequest({
        senderUrl: event.senderFrame === event.sender.mainFrame ? event.senderFrame.url : null,
        payload,
        navigationTargets: options.navigationTargets,
        readBriefNarrative:
          options.readBriefNarrative ??
          (async () => {
            throw new Error('Brief unavailable')
          }),
      }),
    ),
  )
  const memoryOps = [
    [IPC_CHANNELS.memoryList, 'list'],
    [IPC_CHANNELS.memoryCorrect, 'correct'],
    [IPC_CHANNELS.memoryForget, 'forget'],
  ] as const
  for (const [channel, op] of memoryOps) {
    handleLocked(channel, (event, payload: unknown) =>
      guardIpcHandler(() =>
        handleMemoryRequest({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          memory: options.memory,
          op,
        }),
      ),
    )
  }
  handleLocked(IPC_CHANNELS.workViewGet, (event, payload: unknown) =>
    guardIpcHandlerAsync(() =>
      handleWorkViewRequest({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        readWorkView: options.readWorkView,
      }),
    ),
  )
  const sources = options.sources
  if (sources) {
    handleLocked(IPC_CHANNELS.sourcesFreshness, (event, payload: unknown) =>
      guardIpcHandler(() =>
        handleSourcesFreshness({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          sources,
        }),
      ),
    )
    handleLocked(IPC_CHANNELS.sourcesReadNow, (event, payload: unknown) =>
      guardIpcHandlerAsync(() =>
        handleSourcesReadNow({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          sources,
        }),
      ),
    )
  }
  const agentLoop = options.agentLoop
  if (agentLoop) {
    handleLocked(IPC_CHANNELS.loopStatus, (event, payload: unknown) =>
      guardIpcHandler(() =>
        handleLoopStatus({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          agentLoop,
        }),
      ),
    )
    handleLocked(IPC_CHANNELS.loopRunNow, (event, payload: unknown) =>
      guardIpcHandler(() =>
        handleLoopRunNow({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          agentLoop,
        }),
      ),
    )
  }
  handleLocked(IPC_CHANNELS.calendarGet, (event, payload: unknown) =>
    guardIpcHandlerAsync(() =>
      handleCalendarViewRequest({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        readCalendarView: options.readCalendarView,
        activity,
        calendarName: () => {
          if (!options.database) return undefined
          const chosen = getCalendarPath(options.database)
          return chosen ? basename(chosen) : undefined
        },
      }),
    ),
  )
  const calendar = options.calendar
  if (calendar) {
    handleLocked(IPC_CHANNELS.calendarPickFile, (event, payload: unknown) =>
      guardIpcHandlerAsync(() =>
        handleCalendarPickFile({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          pickFile: () => calendar.pickFile(),
        }),
      ),
    )
    handleLocked(IPC_CHANNELS.calendarDisconnect, (event, payload: unknown) =>
      guardIpcHandlerAsync(() =>
        handleCalendarDisconnect({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          disconnect: () => calendar.disconnect(),
        }),
      ),
    )
  }
  handleLocked(IPC_CHANNELS.commitmentList, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleCommitmentListRequest({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        listCommitments: options.listCommitments,
      }),
    ),
  )
  const ownerOps = [
    [IPC_CHANNELS.commitmentAdd, 'add'],
    [IPC_CHANNELS.commitmentEdit, 'edit'],
    [IPC_CHANNELS.commitmentSetStatus, 'set-status'],
    [IPC_CHANNELS.commitmentReopen, 'reopen'],
  ] as const
  for (const [channel, op] of ownerOps) {
    handleLocked(channel, (event, payload: unknown) =>
      guardIpcHandler(() =>
        handleOwnerCommitmentRequest({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          op,
          actions: options.ownerCommitments,
          activity,
        }),
      ),
    )
  }
  handleLocked(IPC_CHANNELS.keyCommitmentGet, (event, payload: unknown) =>
    guardIpcHandlerAsync(() =>
      handleKeyCommitmentRequest({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        keyCommitment: options.keyCommitment,
      }),
    ),
  )
  handleLocked(IPC_CHANNELS.keyCommitmentCheck, (event, payload: unknown) => {
    const session = options.auth?.unlockedSession()
    const ownsWindow = options.captureCalendarCheckOwner?.(event.sender)
    const frame = event.senderFrame
    return guardIpcHandlerAsync(() =>
      handleKeyCommitmentCheckRequest({
        senderUrl: frame === event.sender.mainFrame ? (frame?.url ?? null) : null,
        payload,
        navigationTargets: options.navigationTargets,
        keyCommitment: options.keyCommitment,
        activity,
        isActionCurrent: () =>
          session != null && session === options.auth?.unlockedSession() && ownsWindow?.() === true,
      }),
    )
  })
  const listPlugins = options.listPlugins
  if (listPlugins) {
    handleLocked(IPC_CHANNELS.pluginList, (event, payload: unknown) =>
      guardIpcHandler(() =>
        handlePluginListRequest({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          list: listPlugins,
        }),
      ),
    )
  }
  const runPlugin = options.runPlugin
  if (runPlugin) {
    handleLocked(IPC_CHANNELS.pluginRun, (event, payload: unknown) =>
      guardIpcHandler(() =>
        handlePluginRunRequest({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          run: runPlugin,
        }),
      ),
    )
  }
  const listMarketplace = options.listMarketplace
  if (listMarketplace) {
    handleLocked(IPC_CHANNELS.marketplaceList, (event, payload: unknown) =>
      guardIpcHandler(() =>
        handleMarketplaceListRequest({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          list: listMarketplace,
        }),
      ),
    )
  }
  const installMarketplacePlugin = options.installMarketplacePlugin
  if (installMarketplacePlugin) {
    handleLocked(IPC_CHANNELS.marketplaceInstall, (event, payload: unknown) =>
      guardIpcHandler(() =>
        handleMarketplaceInstallRequest({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          install: installMarketplacePlugin,
        }),
      ),
    )
  }
  const setPluginEnabled = options.setPluginEnabled
  if (setPluginEnabled) {
    handleLocked(IPC_CHANNELS.pluginSetEnabled, (event, payload: unknown) =>
      guardIpcHandler(() =>
        handlePluginSetEnabledRequest({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          navigationTargets: options.navigationTargets,
          setEnabled: setPluginEnabled,
        }),
      ),
    )
  }
  const updates: ReadonlyArray<readonly [string, UpdateAction]> = [
    [IPC_CHANNELS.updateState, 'state'],
    [IPC_CHANNELS.updateCheck, 'check'],
    [IPC_CHANNELS.updateDownload, 'download'],
    [IPC_CHANNELS.updateInstall, 'install'],
    [IPC_CHANNELS.updateGetChannel, 'get-channel'],
    [IPC_CHANNELS.updateSetChannel, 'set-channel'],
    [IPC_CHANNELS.updateGetFeed, 'get-feed'],
    [IPC_CHANNELS.updateRollback, 'rollback'],
  ]
  for (const [channel, action] of updates) {
    handleLocked(channel, (event, payload: unknown) =>
      guardIpcHandlerAsync<
        Extract<UpdateStateResult, { ok: true }>['data'] | UpdateFeed | { channel: UpdateChannel }
      >(() =>
        handleUpdaterRequest({
          senderUrl: event.senderFrame?.url ?? null,
          payload,
          action,
          navigationTargets: options.navigationTargets,
          updater: options.updater,
        }),
      ),
    )
  }
  const mailOps: ReadonlyArray<readonly [string, MailAction]> = [
    [IPC_CHANNELS.mailGetState, 'get-state'],
    [IPC_CHANNELS.mailSetFolder, 'set-folder'],
    [IPC_CHANNELS.mailPickFolder, 'pick-folder'],
    [IPC_CHANNELS.mailPoll, 'poll'],
    [IPC_CHANNELS.mailMarkHandled, 'mark-handled'],
    [IPC_CHANNELS.mailConnect, 'connect'],
    [IPC_CHANNELS.mailDownloadFlow, 'download-flow'],
  ]
  const mail = options.mail
  if (mail) {
    for (const [channel, action] of mailOps) {
      handleLocked(channel, (event, payload: unknown) =>
        guardIpcHandlerAsync<
          | MailStateViewIpc
          | { handled: boolean }
          | { opened: boolean }
          | {
              path: string | null
            }
        >(() =>
          handleMailRequest({
            senderUrl: event.senderFrame?.url ?? null,
            payload,
            action,
            navigationTargets: options.navigationTargets,
            mail,
            pickMailFolder: options.pickMailFolder ?? (async () => null),
          }),
        ),
      )
    }
  }
  handleLocked(IPC_CHANNELS.providerOpenConsole, (event, payload: unknown) =>
    guardIpcHandlerAsync(() =>
      handleProviderConsoleRequest({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        openExternal: options.openExternal,
      }),
    ),
  )
  handleLocked(IPC_CHANNELS.appGetVersion, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleGetVersion({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        appInfo: options.appInfo,
        navigationTargets: options.navigationTargets,
      }),
    ),
  )

  const studioOperations: ReadonlyArray<readonly [string, StudioOperation]> = [
    [IPC_CHANNELS.studioList, 'list'],
    [IPC_CHANNELS.studioGet, 'get'],
    [IPC_CHANNELS.studioCreate, 'create'],
    [IPC_CHANNELS.studioUpdate, 'update'],
    [IPC_CHANNELS.studioDelete, 'delete'],
    [IPC_CHANNELS.studioPublish, 'publish'],
    [IPC_CHANNELS.studioPublicationList, 'publication-list'],
    [IPC_CHANNELS.studioPublicationGet, 'publication-get'],
    [IPC_CHANNELS.studioPublicationDecide, 'publication-decide'],
  ]
  for (const [channel, operation] of studioOperations) {
    handleLocked(channel, (event, payload: unknown) =>
      guardIpcHandler(() =>
        handleStudioRequest(
          {
            senderUrl: event.senderFrame?.url ?? null,
            payload,
            navigationTargets: options.navigationTargets,
            store: options.studio ?? null,
          },
          operation,
        ),
      ),
    )
  }

  handleLocked(IPC_CHANNELS.inboxList, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleListInbox({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        listInbox: options.listInbox,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.inboxCards, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleInboxCards({
        owner: event.sender,
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        cards: options.inboxCards,
      }),
    ),
  )
  handleLocked(IPC_CHANNELS.inboxCardSeen, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleInboxCardSeen({
        owner: event.sender,
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        cards: options.inboxCards,
      }),
    ),
  )
  handleLocked(IPC_CHANNELS.inboxCardAccept, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleInboxCardAccept({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        cards: options.inboxCards,
      }),
    ),
  )
  handleLocked(IPC_CHANNELS.inboxCardDismiss, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleInboxCardDismiss({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        cards: options.inboxCards,
      }),
    ),
  )
  handleLocked(IPC_CHANNELS.inboxCardEdit, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleInboxCardEdit({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        cards: options.inboxCards,
      }),
    ),
  )
  handleLocked(IPC_CHANNELS.inboxCardSnooze, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleInboxCardSnooze({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        cards: options.inboxCards,
      }),
    ),
  )
  handleLocked(IPC_CHANNELS.inboxCardMoreInfo, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleInboxCardMoreInfo({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        cards: options.inboxCards,
      }),
    ),
  )
  handleLocked(IPC_CHANNELS.inboxCardRestore, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleInboxCardRestore({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        cards: options.inboxCards,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.ledgerList, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleLedgerList({
        senderUrl: event.senderFrame === event.sender.mainFrame ? event.senderFrame.url : null,
        payload,
        navigationTargets: options.navigationTargets,
        database: options.database,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.ledgerGetDetail, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleLedgerDetail({
        senderUrl: event.senderFrame === event.sender.mainFrame ? event.senderFrame.url : null,
        payload,
        navigationTargets: options.navigationTargets,
        database: options.database,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.ledgerClear, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleLedgerClear({
        senderUrl: event.senderFrame === event.sender.mainFrame ? event.senderFrame.url : null,
        payload,
        navigationTargets: options.navigationTargets,
        database: options.database,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.activityList, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleActivityList({
        senderUrl: event.senderFrame === event.sender.mainFrame ? event.senderFrame.url : null,
        payload,
        navigationTargets: options.navigationTargets,
        database: options.database,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.activityExport, (event, payload: unknown) =>
    guardIpcHandlerAsync(() =>
      handleActivityExport({
        senderUrl: event.senderFrame === event.sender.mainFrame ? event.senderFrame.url : null,
        payload,
        navigationTargets: options.navigationTargets,
        database: options.database,
        saveExport: options.saveActivityExport,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.settingsList, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleSettingsList({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        database: options.database,
        secrets: options.secrets,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.settingsSet, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleSettingsSet({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        database: options.database,
        activity,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.modelReadiness, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleAiReadiness({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        database: options.database,
        secrets: options.secrets,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.dataSourceGet, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleGetDataSource({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        dataSource: options.dataSource,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.dataSourceSet, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleSetDataSource({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        dataSource: options.dataSource,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.dataSourcePick, (event, payload: unknown) =>
    guardIpcHandlerAsync(() =>
      handlePickDataSource({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        dataSource: options.dataSource,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.dataSourceCheck, (event, payload: unknown) =>
    guardIpcHandlerAsync(() =>
      handleCheckDataSource({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        dataSource: options.dataSource,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.secretSet, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleSetSecret({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        secrets: options.secrets,
        activity,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.secretGet, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleGetSecret({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        secrets: options.secrets,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.secretHas, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleHasSecret({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        secrets: options.secrets,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.secretDelete, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleDeleteSecret({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        secrets: options.secrets,
        activity,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.arrivalGet, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleGetArrival({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        database: options.database,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.arrivalComplete, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleCompleteArrival({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        database: options.database,
      }),
    ),
  )

  for (const [channel, operation] of [
    [IPC_CHANNELS.localProfileGet, 'get'],
    [IPC_CHANNELS.localProfileSave, 'save'],
  ] as const) {
    handleLocked(channel, (event, payload: unknown) =>
      guardIpcHandler(() =>
        handleLocalProfile({
          senderUrl: event.senderFrame === event.sender.mainFrame ? event.senderFrame.url : null,
          payload,
          navigationTargets: options.navigationTargets,
          database: options.database,
          operation,
        }),
      ),
    )
  }

  handleLocked(IPC_CHANNELS.onboardingRecord, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleOnboardingRecord({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        onboarding: options.onboarding,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.onboardingExport, (event, payload: unknown) =>
    guardIpcHandlerAsync(() =>
      handleOnboardingExport({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        onboarding: options.onboarding,
        saveExport: options.saveOnboardingExport,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.sampleDeskUse, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleUseSampleDesk({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        sampleDesk: options.sampleDesk,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.sampleDeskClear, (event, payload: unknown) =>
    guardIpcHandler(() =>
      handleClearSampleDesk({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        sampleDesk: options.sampleDesk,
      }),
    ),
  )

  handleLocked(IPC_CHANNELS.modelChat, (event, payload: unknown) =>
    guardIpcHandlerAsync(() =>
      handleModelChat({
        senderUrl: event.senderFrame?.url ?? null,
        payload,
        navigationTargets: options.navigationTargets,
        model: options.model,
      }),
    ),
  )
}
