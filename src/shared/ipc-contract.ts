import { z } from 'zod'
import { PRESENTATION_PDF_EXPORTS } from './activity-preset'
import { briefNarrativeSchema, briefSchema } from './brief'
import { calendarViewSchema } from './calendar'
import {
  commitmentAddRequestSchema,
  commitmentEditRequestSchema,
  commitmentErrorCodes,
  commitmentReopenRequestSchema,
  commitmentSchema,
  commitmentSetStatusRequestSchema,
} from './commitment'
import {
  keyCommitmentCheckRequestSchema,
  keyCommitmentGetRequestSchema,
  keyCommitmentSchema,
} from './key-commitment'
import { localProfileSchema } from './local-profile'
import { modelErrorFieldSchema, modelReplySchema } from './model'
import { onboardingRecordRequestSchema } from './onboarding'
import { marketplaceEntriesSchema, pluginRunResultSchema, pluginSummariesSchema } from './plugins'
import { sourceReadNowRequestSchema, sourcesFreshnessSchema } from './sources'
import { workViewSchema } from './work-view'
import { workbookDeltaResultSchema, workbookMappingSchema } from './workbook'

/**
 * The typed IPC contract shared by the main process, the preload script and the
 * renderer. Channel names live here as constants so no side ever hardcodes a
 * string, and every payload is described by a zod schema whose inferred type is
 * the only type the TS code uses.
 */

export { IPC_CHANNELS, type IpcChannel } from './ipc-channels'

export const ipcErrorCodeSchema = z.enum([
  'INVALID_PAYLOAD',
  'UNTRUSTED_SENDER',
  'INTERNAL',
  'MODEL_NOT_CONFIGURED',
  'MODEL_TIMEOUT',
  'MODEL_UNAUTHORIZED',
  'MODEL_RATE_LIMITED',
  'MODEL_INVALID_RESPONSE',
  'MODEL_NETWORK',
  'MODEL_PROVIDER_ERROR',
  'WORKBOOK_NO_DATA_SOURCE',
  'WORKBOOK_FILE_MISSING',
  'WORKBOOK_INVALID',
  'UPDATE_NOT_CONFIGURED',
  'UPDATE_FEED_INSECURE',
  'UPDATE_IN_PROGRESS',
  'NO_UPDATE_AVAILABLE',
  'NO_UPDATE_DOWNLOADED',
  'UPDATE_CHECK_FAILED',
  'UPDATE_DOWNLOAD_FAILED',
  'UPDATE_INSTALL_UNSUPPORTED',
  'ASK_QUEUE_FULL',
  'ASK_SAMPLE_LOCAL',
  'NO_ROLLBACK_AVAILABLE',
  'ROLLBACK_FAILED',
  'ACTION_UNAVAILABLE',
  'MEMORY_NOT_FOUND',
  'MEMORY_NOT_ACTIVE',
  'MEMORY_DUPLICATE',
  'MEMORY_UNAVAILABLE',
  'MAIL_FOLDER_INVALID',
  'MAIL_FOLDER_MISSING',
  'MAIL_FOLDER_UNREADABLE',
  'MAIL_ITEM_NOT_FOUND',
  'PLUGIN_NOT_INSTALLED',
  'PLUGIN_TAMPERED',
  'PLUGIN_UNTRUSTED',
  'PLUGIN_INELIGIBLE',
  'PLUGIN_RUN_FAILED',
  'STUDIO_NOT_FOUND',
  'STUDIO_DUPLICATE_ID',
  'STUDIO_REVISION_CONFLICT',
  'STUDIO_VALIDATION_FAILED',
  'STUDIO_UNAVAILABLE',
  ...commitmentErrorCodes,
  'MARKETPLACE_UNAVAILABLE',
  'PLUGIN_INSTALL_FAILED',
  'WORKBOOK_READ_FAILED',
  'CALENDAR_UNAVAILABLE',
  'ONBOARDING_UNAVAILABLE',
  'INBOX_UNAVAILABLE',
  'CALENDAR_FILE_INVALID',
  'ASK_OVERALL_TIMEOUT',
  'LEDGER_NOT_FOUND',
  'PRESENTATION_BUSY',
  'PRESENTATION_STALE',
  'PRESENTATION_DRAFT_CHANGED',
  'PRESENTATION_DRAFT_UNAVAILABLE',
  'PRESENTATION_RENDER_FAILED',
  'PRESENTATION_SAVE_FAILED',
  'PRESENTATION_FILE_EXISTS',
  'LOCKED',
  'AUTH_FAILED',
  'PROFILE_EXISTS',
  'FOLLOW_THROUGH_CHANGED',
  'FOLLOW_THROUGH_UNAVAILABLE',
  'FOLLOW_THROUGH_CALENDAR',
  'FOLLOW_THROUGH_LIMIT',
])

export type IpcErrorCode = z.infer<typeof ipcErrorCodeSchema>

export const ipcErrorSchema = z.object({
  code: ipcErrorCodeSchema,
  message: z.string(),
  /** The control a model failure points at, when the main process can tell. */
  field: modelErrorFieldSchema.optional(),
})

export type IpcError = z.infer<typeof ipcErrorSchema>

/** The generic shape of the envelope every handler resolves with. */
export type IpcResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: IpcError }

/** Every handler resolves with this envelope; it never rejects for app errors. */
export const ipcResultSchema = <T extends z.ZodType>(data: T) =>
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), data }),
    z.object({ ok: z.literal(false), error: ipcErrorSchema }),
  ])

/** Versions and platform of the running app, read in the main process. */
export const appInfoSchema = z.object({
  version: z.string(),
  electron: z.string(),
  chrome: z.string(),
  node: z.string(),
  platform: z.string(),
})

export type AppInfo = z.infer<typeof appInfoSchema>

export const appInfoResultSchema = ipcResultSchema(appInfoSchema)

export type AppGetVersionResult = z.infer<typeof appInfoResultSchema>

/** Local profile state. There is no account or server behind this gate. */
export const authStateSchema = z.object({
  state: z.enum(['setup-required', 'locked', 'unlocked']),
})
export type AuthState = z.infer<typeof authStateSchema>
export const authStateResultSchema = ipcResultSchema(authStateSchema)
export type AuthStateResult = z.infer<typeof authStateResultSchema>
export const authStatusRequestSchema = z.void()
export const authLogoutRequestSchema = z.void()
export const authSetupRequestSchema = z.strictObject({
  passphrase: z.string().min(8).max(256),
})
export type AuthSetupRequest = z.infer<typeof authSetupRequestSchema>
export const authLoginRequestSchema = z.strictObject({
  passphrase: z.string().min(1).max(256),
})
export type AuthLoginRequest = z.infer<typeof authLoginRequestSchema>

/** `app:get-version` takes no arguments. */
export const appGetVersionRequestSchema = z.void()

/** One item from the local inbox store, serialized for the bridge. */
export const inboxItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  source: z.string(),
  /** Epoch milliseconds. */
  receivedAt: z.number(),
  read: z.boolean(),
})

export type InboxItem = z.infer<typeof inboxItemSchema>

export const inboxListResultSchema = ipcResultSchema(z.array(inboxItemSchema))

export type InboxListResult = z.infer<typeof inboxListResultSchema>

/** Metadata only: the stored text is fetched lazily through `ledger:get-detail`. */
export const ledgerEntrySchema = z.object({
  id: z.string(),
  endpoint: z.string(),
  startedAt: z.number(),
  purpose: z.string(),
  outcome: z.string(),
  durationMs: z.number().nullable(),
  requestBytes: z.number().nullable(),
  responseBytes: z.number().nullable(),
})
/** A page of ledger rows. Omitted fields mean the newest 50. */
export const ledgerListRequestSchema = z
  .object({
    offset: z.number().int().min(0).max(1_000_000).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  })
  .strict()
  .optional()
export type LedgerListRequest = z.infer<typeof ledgerListRequestSchema>
export const ledgerListResultSchema = ipcResultSchema(z.array(ledgerEntrySchema))
export type LedgerListResult = z.infer<typeof ledgerListResultSchema>

/** One call's stored text, read on demand so list pages stay bounded. */
export const ledgerDetailRequestSchema = z.strictObject({
  id: z.string().trim().min(1).max(200),
})
export type LedgerDetailRequest = z.infer<typeof ledgerDetailRequestSchema>
export const ledgerDetailSchema = z.object({
  id: z.string(),
  requestText: z.string().nullable(),
  responseText: z.string().nullable(),
  requestTruncated: z.boolean(),
  responseTruncated: z.boolean(),
})
export type LedgerDetail = z.infer<typeof ledgerDetailSchema>
export const ledgerDetailResultSchema = ipcResultSchema(ledgerDetailSchema)
export type LedgerDetailResult = z.infer<typeof ledgerDetailResultSchema>

/** `ledger:clear` takes no arguments; it clears finished calls and reports the count. */
export const ledgerClearRequestSchema = z.void()
export const ledgerClearResultSchema = ipcResultSchema(
  z.object({ cleared: z.number().int().nonnegative() }),
)
export type LedgerClearResult = z.infer<typeof ledgerClearResultSchema>

/**
 * One row of the activity trail. Metadata only: a target is a display name or
 * an id, never a path, a subject, a body, a value or a secret; prompt and
 * answer text stay behind `ledger:get-detail` for Model call rows.
 */
export const activityKindSchema = z.enum([
  'Decision',
  'Memory',
  'Model call',
  'File',
  'Mail',
  'Settings',
  'Agent',
])
export type ActivityKind = z.infer<typeof activityKindSchema>

export const activityEntrySchema = z.object({
  id: z.string(),
  ts: z.number(),
  kind: activityKindSchema,
  action: z.string(),
  target: z.string(),
  status: z.string(),
  detailCode: z.string().nullable(),
  routine: z.boolean(),
  modelCallId: z.string().nullable(),
  modelOrPurpose: z.string().nullable(),
  durationMs: z.number().nullable(),
  requestBytes: z.number().nullable(),
  responseBytes: z.number().nullable(),
})
export type ActivityEntry = z.infer<typeof activityEntrySchema>

/** A bounded trail page; routine rows are excluded unless asked for. */
export const activityListRequestSchema = z
  .object({
    preset: z.literal(PRESENTATION_PDF_EXPORTS).optional(),
    kind: activityKindSchema.optional(),
    search: z.string().trim().max(200).optional(),
    showRoutine: z.boolean().optional(),
    offset: z.number().int().min(0).max(1_000_000).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  })
  .strict()
  .optional()
export type ActivityListRequest = z.infer<typeof activityListRequestSchema>

export const activityListDataSchema = z.object({
  rows: z.array(activityEntrySchema),
  total: z.number().int().nonnegative(),
  routineHidden: z.number().int().nonnegative(),
  counts: z.array(z.object({ kind: activityKindSchema, count: z.number().int().nonnegative() })),
})
export type ActivityListData = z.infer<typeof activityListDataSchema>
export const activityListResultSchema = ipcResultSchema(activityListDataSchema)
export type ActivityListResult = z.infer<typeof activityListResultSchema>

/** Export the rows matching the same filters; main owns the save dialog. */
export const activityExportRequestSchema = z
  .object({
    preset: z.literal(PRESENTATION_PDF_EXPORTS).optional(),
    kind: activityKindSchema.optional(),
    search: z.string().trim().max(200).optional(),
    showRoutine: z.boolean().optional(),
  })
  .strict()
  .optional()
export type ActivityExportRequest = z.infer<typeof activityExportRequestSchema>
export const activityExportResultSchema = ipcResultSchema(
  z.object({
    saved: z.boolean(),
    path: z.string().optional(),
    count: z.number().int().nonnegative(),
  }),
)
export type ActivityExportResult = z.infer<typeof activityExportResultSchema>

/** One v0.1.2 setting with its effective value; secret values never cross. */
export const settingEntrySchema = z.object({
  key: z.string(),
  kind: z.enum(['boolean', 'choice', 'text', 'secret']),
  value: z.union([z.boolean(), z.number(), z.string(), z.null()]),
  options: z.array(z.union([z.number(), z.string()])).optional(),
  /** For a secret setting only: whether a value is stored, never the value. */
  hasValue: z.boolean().optional(),
})
export type SettingEntry = z.infer<typeof settingEntrySchema>
export const settingsListRequestSchema = z.void()
export const settingsListResultSchema = ipcResultSchema(z.array(settingEntrySchema))
export type SettingsListResult = z.infer<typeof settingsListResultSchema>
export const settingsSetRequestSchema = z.strictObject({
  key: z.string().trim().min(1).max(128),
  value: z.union([z.boolean(), z.number().finite(), z.string().max(64 * 1024)]),
})
export type SettingsSetRequest = z.infer<typeof settingsSetRequestSchema>
export const settingsSetResultSchema = ipcResultSchema(settingEntrySchema)
export type SettingsSetResult = z.infer<typeof settingsSetResultSchema>

/** `inbox:list` takes no arguments. */
export const inboxListRequestSchema = z.void()

/** A folder the agent reads from. Bounded so one payload cannot bloat the store. */
export const dataSourcePathSchema = z.string().trim().min(1).max(4096)

/** The current data source and whether it is still the app default. */
export const dataSourceInfoSchema = z.object({
  path: dataSourcePathSchema,
  isDefault: z.boolean(),
})

export type DataSourceInfo = z.infer<typeof dataSourceInfoSchema>

export const dataSourceGetResultSchema = ipcResultSchema(dataSourceInfoSchema)

export type DataSourceGetResult = z.infer<typeof dataSourceGetResultSchema>

/** `data-source:get` takes no arguments. */
export const dataSourceGetRequestSchema = z.void()

/** `null` means "use the app's default data folder". */
export const dataSourceSetRequestSchema = z.object({
  path: dataSourcePathSchema.nullable(),
})

export type DataSourceSetRequest = z.infer<typeof dataSourceSetRequestSchema>

export const dataSourceSetResultSchema = ipcResultSchema(z.object({ path: dataSourcePathSchema }))

export type DataSourceSetResult = z.infer<typeof dataSourceSetResultSchema>

export const dataSourcePickResultSchema = ipcResultSchema(
  z.object({ path: dataSourcePathSchema.nullable() }),
)

export type DataSourcePickResult = z.infer<typeof dataSourcePickResultSchema>

/** `data-source:pick` takes no arguments; the folder is chosen in a native dialog. */
export const dataSourcePickRequestSchema = z.void()

/**
 * What the Arrival data source row may say about the folder's workbook. The
 * three states are the whole vocabulary: a readable workbook, none yet, or one
 * that cannot be read (with a reason the row puts in plain words).
 */
export const dataSourceCheckSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('found') }),
  z.object({ status: z.literal('missing') }),
  z.object({
    status: z.literal('invalid'),
    reason: z.enum(['oversized', 'malformed', 'unreadable']),
  }),
])

export type DataSourceCheck = z.infer<typeof dataSourceCheckSchema>

export type DataSourceCheckResult = IpcResult<DataSourceCheck>

/** A folder to inspect; `null` checks the app's default data folder. */
export const dataSourceCheckRequestSchema = z.strictObject({
  path: dataSourcePathSchema.nullable(),
})

/** A secret's name: a short, non-empty identifier chosen by the caller. */
export const secretNameSchema = z.string().trim().min(1).max(128)

/** Bounds a secret so one payload can never bloat the local database. */
export const secretValueSchema = z
  .string()
  .min(1)
  .max(64 * 1024)

export const secretSetRequestSchema = z.object({
  name: secretNameSchema,
  value: secretValueSchema,
})

export type SecretSetRequest = z.infer<typeof secretSetRequestSchema>

/** `secret:get` and `secret:delete` both address a secret by name. */
export const secretNameRequestSchema = z.object({ name: secretNameSchema })

export type SecretNameRequest = z.infer<typeof secretNameRequestSchema>

export const secretSetResultSchema = ipcResultSchema(z.object({ name: secretNameSchema }))

export type SecretSetResult = z.infer<typeof secretSetResultSchema>

export const secretGetResultSchema = ipcResultSchema(
  z.object({ name: secretNameSchema, value: z.string().nullable() }),
)

export type SecretGetResult = z.infer<typeof secretGetResultSchema>

/** Whether a secret exists, without decrypting or returning its value. */
export const secretHasResultSchema = ipcResultSchema(
  z.object({ name: secretNameSchema, exists: z.boolean() }),
)

export type SecretHasResult = z.infer<typeof secretHasResultSchema>

export const secretDeleteResultSchema = ipcResultSchema(
  z.object({ name: secretNameSchema, deleted: z.boolean() }),
)

export type SecretDeleteResult = z.infer<typeof secretDeleteResultSchema>

/** Whether Arrival has been completed, with or without an AI key. */
const arrivalStateSchema = z.object({ completed: z.boolean() })

export const arrivalGetRequestSchema = z.void()
const arrivalGetResultSchema = ipcResultSchema(arrivalStateSchema)
export type ArrivalGetResult = z.infer<typeof arrivalGetResultSchema>

export const arrivalCompleteRequestSchema = z.void()
const arrivalCompleteResultSchema = ipcResultSchema(arrivalStateSchema)
export type ArrivalCompleteResult = z.infer<typeof arrivalCompleteResultSchema>

export const localProfileGetRequestSchema = z.void()
export const localProfileResultSchema = ipcResultSchema(localProfileSchema)
export type LocalProfileResult = z.infer<typeof localProfileResultSchema>

/** `sample-desk:use` takes no arguments; the sample folder is created in main. */
export const sampleDeskUseRequestSchema = z.void()
const sampleDeskUseResultSchema = ipcResultSchema(
  z.object({ path: z.string(), active: z.boolean() }),
)
export type SampleDeskUseResult = z.infer<typeof sampleDeskUseResultSchema>

/** `sample-desk:clear` takes no arguments; it is a no-op unless samples are active. */
export const sampleDeskClearRequestSchema = z.void()
const sampleDeskClearResultSchema = ipcResultSchema(z.object({ cleared: z.boolean() }))
export type SampleDeskClearResult = z.infer<typeof sampleDeskClearResultSchema>

/** The envelope of one model call; failures carry a MODEL_* error code. */
export const modelChatResultSchema = ipcResultSchema(modelReplySchema)

export type ModelChatResult = z.infer<typeof modelChatResultSchema>

/**
 * Whether the AI connection can make a call, and the first thing to fix when
 * it cannot. Computed in main from the same settings and secret the model
 * client reads; the key itself never crosses the bridge.
 */
export const aiReadinessStatusSchema = z.enum([
  'ready',
  'off',
  'no-endpoint',
  'invalid-endpoint',
  'no-key',
  'unreadable-key',
  'unknown',
])
export type AiReadinessStatus = z.infer<typeof aiReadinessStatusSchema>

export const aiReadinessSchema = z.strictObject({ status: aiReadinessStatusSchema })
export type AiReadiness = z.infer<typeof aiReadinessSchema>

export const aiReadinessRequestSchema = z.void()
export const aiReadinessResultSchema = ipcResultSchema(aiReadinessSchema)
export type AiReadinessResult = z.infer<typeof aiReadinessResultSchema>

/** The renderer cannot supply a clock or a path. */
export const workbookDeltaRequestSchema = z.strictObject({})
export const workbookDeltaIpcResultSchema = ipcResultSchema(workbookDeltaResultSchema)
export type WorkbookDeltaIpcResult = z.infer<typeof workbookDeltaIpcResultSchema>

/**
 * The mapping card's bounded preview: the chosen file by name only, its sheet
 * names, and at most 50 rows by 12 columns of display text. Reading it never
 * captures a snapshot. The request may name a sheet to preview instead of the
 * saved one; the renderer never names a path.
 */
export const workbookPreviewRequestSchema = z.strictObject({
  sheet: z.string().min(1).max(255).optional(),
})
export type WorkbookPreviewRequest = z.infer<typeof workbookPreviewRequestSchema>

export const workbookPreviewDataSchema = z.strictObject({
  fileName: z.string().nullable(),
  sheets: z.array(z.string()),
  /** The sheet this preview actually read (null for CSV or no file). */
  sheet: z.string().nullable(),
  columns: z.array(z.string()),
  /** Mappable headers, including those beyond the first twelve preview columns. */
  mappingColumns: z.array(z.string().min(1).max(255)).max(16_384).optional(),
  rows: z.array(z.array(z.string())),
  mapping: workbookMappingSchema.nullable(),
  /** True when number formatting could not be read, so values show as stored. */
  formattingUnreadable: z.boolean().optional(),
})
export type WorkbookPreviewData = z.infer<typeof workbookPreviewDataSchema>
export const workbookPreviewResultSchema = ipcResultSchema(workbookPreviewDataSchema)
export type WorkbookPreviewResult = z.infer<typeof workbookPreviewResultSchema>

/**
 * Choosing a workbook file takes no arguments: main owns the native dialog.
 * A pick reports `changed: false` for a cancelled dialog and carries no
 * preview, so a cancel neither claims a choice nor fails on an unreadable
 * old file.
 */
export const workbookPickFileRequestSchema = z.void()
export const workbookPickFileDataSchema = z.discriminatedUnion('changed', [
  z.strictObject({ changed: z.literal(false) }),
  z.strictObject({ changed: z.literal(true), preview: workbookPreviewDataSchema }),
])
export type WorkbookPickFileData = z.infer<typeof workbookPickFileDataSchema>
export const workbookPickFileResultSchema = ipcResultSchema(workbookPickFileDataSchema)
export type WorkbookPickFileResult = z.infer<typeof workbookPickFileResultSchema>

/**
 * Saving the five-role mapping sends the mapping value itself (file name,
 * sheet, role columns by header name). Main validates it against the live
 * workbook and refuses with the plain reason; the answer is the fresh preview.
 */
export const workbookSetMappingRequestSchema = workbookMappingSchema
export type WorkbookSetMappingRequest = z.infer<typeof workbookSetMappingRequestSchema>
export const workbookSetMappingResultSchema = ipcResultSchema(workbookPreviewDataSchema)
export type WorkbookSetMappingResult = z.infer<typeof workbookSetMappingResultSchema>

/**
 * Forgetting the mapping (back to the legacy workbook) takes no arguments:
 * main clears the saved mapping and its snapshots, then answers the fresh
 * preview under whatever fallback file the folder holds.
 */
export const workbookClearMappingRequestSchema = z.void()
export const workbookClearMappingResultSchema = ipcResultSchema(workbookPreviewDataSchema)
export type WorkbookClearMappingResult = z.infer<typeof workbookClearMappingResultSchema>

export const briefGetRequestSchema = z.strictObject({})
export const briefIpcResultSchema = ipcResultSchema(briefSchema)
export type BriefIpcResult = z.infer<typeof briefIpcResultSchema>
export const briefNarrativeRequestSchema = z.strictObject({
  generatedAt: z.number().int().safe(),
  mode: z.literal('owner-requested').optional(),
})
export const briefNarrativeIpcResultSchema = ipcResultSchema(briefNarrativeSchema)
export type BriefNarrativeIpcResult = z.infer<typeof briefNarrativeIpcResultSchema>

export const updateChannelSchema = z.enum(['alpha', 'stable'])
export type UpdateChannel = z.infer<typeof updateChannelSchema>
export const updateSetChannelRequestSchema = z.object({ channel: updateChannelSchema }).strict()
export const updateRequestSchema = z.void()
export const updateStateSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('idle'), version: z.null() }),
  z.object({ status: z.literal('checking'), version: z.null() }),
  z.object({ status: z.literal('not-available'), version: z.null() }),
  z.object({
    status: z.literal('available'),
    version: z.string(),
    releaseNotes: z.string().max(4000).optional(),
    releaseDate: z.string().optional(),
  }),
  z.object({
    status: z.literal('downloading'),
    version: z.string(),
    releaseNotes: z.string().max(4000).optional(),
    releaseDate: z.string().optional(),
  }),
  z.object({
    status: z.literal('downloaded'),
    version: z.string(),
    releaseNotes: z.string().max(4000).optional(),
    releaseDate: z.string().optional(),
  }),
])
export const updateStateResultSchema = ipcResultSchema(updateStateSchema)
export type UpdateStateResult = z.infer<typeof updateStateResultSchema>
export const updateChannelResultSchema = ipcResultSchema(z.object({ channel: updateChannelSchema }))
export type UpdateChannelResult = z.infer<typeof updateChannelResultSchema>
export const updateFeedSchema = z.object({
  configured: z.boolean(),
  host: z.string().nullable(),
  /** Main reports this for the actual package target, not just its OS. */
  installSupported: z.boolean().optional(),
  /** The one-way last-known-good rollback target, omitted when none is older. */
  previousVersion: z.string().optional(),
})
export type UpdateFeed = z.infer<typeof updateFeedSchema>
export const updateFeedResultSchema = ipcResultSchema(updateFeedSchema)
export type UpdateFeedResult = z.infer<typeof updateFeedResultSchema>

export const memoryListRequestSchema = z.strictObject({
  query: z.string().trim().max(500).optional(),
})
export const memoryCorrectRequestSchema = z.strictObject({
  id: z.string().uuid(),
  content: z.string().trim().min(1).max(2000),
})
export const memoryForgetRequestSchema = z.strictObject({ id: z.string().uuid() })
export const memoryEntrySchema = z.object({
  id: z.string(),
  kind: z.enum(['belief', 'fact', 'preference', 'skill']),
  content: z.string(),
  reason: z.string(),
  status: z.enum(['active', 'corrected', 'forgotten']),
})
export type MemoryListRequest = z.infer<typeof memoryListRequestSchema>
export type MemoryCorrectRequest = z.infer<typeof memoryCorrectRequestSchema>
export type MemoryForgetRequest = z.infer<typeof memoryForgetRequestSchema>
export type MemoryEntry = z.infer<typeof memoryEntrySchema>

/** The connected calendar and its upcoming events. It takes no arguments. */
export const calendarViewRequestSchema = z.strictObject({})
export const calendarViewResultSchema = ipcResultSchema(calendarViewSchema)
export type CalendarViewResult = z.infer<typeof calendarViewResultSchema>

/**
 * Choosing, replacing or disconnecting the calendar file takes no arguments:
 * main owns the native dialog and the renderer never names a path. A pick
 * reports `changed: false` for a cancelled dialog and carries no view, so a
 * cancel neither claims a connection nor fails on an unreadable old one.
 */
export const calendarPickFileRequestSchema = z.void()
export const calendarPickFileDataSchema = z.discriminatedUnion('changed', [
  z.strictObject({ changed: z.literal(false) }),
  z.strictObject({ changed: z.literal(true), view: calendarViewSchema }),
])
export type CalendarPickFileData = z.infer<typeof calendarPickFileDataSchema>
export const calendarPickFileResultSchema = ipcResultSchema(calendarPickFileDataSchema)
export type CalendarPickFileResult = z.infer<typeof calendarPickFileResultSchema>
export const calendarDisconnectRequestSchema = z.void()
export const calendarDisconnectResultSchema = ipcResultSchema(calendarViewSchema)
export type CalendarDisconnectResult = z.infer<typeof calendarDisconnectResultSchema>

/** The combined workbook, calendar and mail view. It takes no arguments. */
export const workViewGetRequestSchema = z.strictObject({})
export const workViewIpcResultSchema = ipcResultSchema(workViewSchema)
export type WorkViewIpcResult = z.infer<typeof workViewIpcResultSchema>

/** The commitments on this desk, read-only: the agent proposes any change. */
export const commitmentListResultSchema = ipcResultSchema(z.array(commitmentSchema))
export type CommitmentListResult = z.infer<typeof commitmentListResultSchema>

/** Direct owner commitment actions from the Desk card (no approval card). */
export const commitmentAddResultSchema = ipcResultSchema(commitmentSchema)
export type CommitmentAddResult = z.infer<typeof commitmentAddResultSchema>
export const commitmentEditResultSchema = ipcResultSchema(commitmentSchema)
export type CommitmentEditResult = z.infer<typeof commitmentEditResultSchema>
export const commitmentSetStatusResultSchema = ipcResultSchema(commitmentSchema)
export type CommitmentSetStatusResult = z.infer<typeof commitmentSetStatusResultSchema>
export const commitmentReopenResultSchema = ipcResultSchema(commitmentSchema)
export type CommitmentReopenResult = z.infer<typeof commitmentReopenResultSchema>

/** Today's key commitment read model and its tracked check toggle. */
export const keyCommitmentGetResultSchema = ipcResultSchema(keyCommitmentSchema)
export type KeyCommitmentGetResult = z.infer<typeof keyCommitmentGetResultSchema>
export const keyCommitmentCheckResultSchema = ipcResultSchema(
  z.strictObject({ saved: z.literal(true) }),
)
export type KeyCommitmentCheckResult = z.infer<typeof keyCommitmentCheckResultSchema>

export {
  commitmentAddRequestSchema,
  commitmentEditRequestSchema,
  commitmentReopenRequestSchema,
  commitmentSetStatusRequestSchema,
  keyCommitmentCheckRequestSchema,
  keyCommitmentGetRequestSchema,
}
/** One mail check's outcome, as the Mail card and Inbox render it. */
export const mailStatusSchema = z.object({
  state: z.enum(['unconfigured', 'watching', 'error']),
  folder: z.string().nullable(),
  checkedAt: z.number().nullable(),
  messages: z.number(),
  unparsed: z.number(),
  filed: z.number(),
  lastError: z.string(),
})

export const mailStateViewSchema = z.object({
  status: mailStatusSchema,
  templateUrl: z.string(),
  importUrl: z.string(),
  signInUrl: z.string(),
  selfAddress: z.string(),
  observedOutbound: z.boolean(),
  disconnected: z.literal(true).optional(),
})

export type MailStateViewIpc = z.infer<typeof mailStateViewSchema>

/** `mail:get-state` takes no arguments. */
export const mailGetStateRequestSchema = z.void()
export const mailGetStateResultSchema = ipcResultSchema(mailStateViewSchema)
export type MailGetStateResult = z.infer<typeof mailGetStateResultSchema>

/** The chosen folder, or null to disconnect mail. */
export const mailSetFolderRequestSchema = z.strictObject({
  path: dataSourcePathSchema.nullable(),
})
export type MailSetFolderRequest = z.infer<typeof mailSetFolderRequestSchema>
export const mailSetFolderResultSchema = ipcResultSchema(mailStateViewSchema)
export type MailSetFolderResult = z.infer<typeof mailSetFolderResultSchema>

/** `mail:poll` takes no arguments; it re-reads the chosen folder now. */
export const mailPollRequestSchema = z.void()
export const mailPollResultSchema = ipcResultSchema(mailStateViewSchema)
export type MailPollResult = z.infer<typeof mailPollResultSchema>

/** One inbox line to mark handled. */
export const mailMarkHandledRequestSchema = z.strictObject({
  itemId: z.string().trim().min(1).max(4096),
})
export type MailMarkHandledRequest = z.infer<typeof mailMarkHandledRequestSchema>
export const mailMarkHandledResultSchema = ipcResultSchema(z.object({ handled: z.boolean() }))
export type MailMarkHandledResult = z.infer<typeof mailMarkHandledResultSchema>

/** `mail:connect` takes no arguments: it opens the setup pages and writes the package. */
export const mailConnectRequestSchema = z.void()
export const mailConnectResultSchema = ipcResultSchema(
  z.object({ opened: z.boolean(), packagePath: z.string().nullable() }),
)
export type MailConnectResult = z.infer<typeof mailConnectResultSchema>

/** One provider's console page. The renderer names the id; main owns the URL. */
export const providerOpenConsoleRequestSchema = z.strictObject({
  providerId: z.string().trim().min(1).max(64),
})
export type ProviderOpenConsoleRequest = z.infer<typeof providerOpenConsoleRequestSchema>
export const providerOpenConsoleResultSchema = ipcResultSchema(z.object({ opened: z.boolean() }))
export type ProviderOpenConsoleResult = z.infer<typeof providerOpenConsoleResultSchema>

/** `mail:download-flow` saves the bundled package without opening a browser. */
export const mailDownloadFlowRequestSchema = z.void()
export const mailDownloadFlowResultSchema = ipcResultSchema(
  z.object({ saved: z.boolean(), path: z.string().nullable() }),
)
export type MailDownloadFlowResult = z.infer<typeof mailDownloadFlowResultSchema>

/** The installed plugins and their eligibility. It takes no arguments. */
export const pluginListIpcResultSchema = ipcResultSchema(pluginSummariesSchema)
export type PluginListIpcResult = z.infer<typeof pluginListIpcResultSchema>

/** One plugin's rendered card. The request names the plugin id. */
export const pluginRunIpcResultSchema = ipcResultSchema(pluginRunResultSchema)
export type PluginRunIpcResult = z.infer<typeof pluginRunIpcResultSchema>

/** The marketplace catalog with each entry's local install and enabled state. */
const marketplaceListIpcResultSchema = ipcResultSchema(marketplaceEntriesSchema)
export type MarketplaceListIpcResult = z.infer<typeof marketplaceListIpcResultSchema>

/** After an install or an enable toggle the whole refreshed catalog is returned. */
const marketplaceInstallIpcResultSchema = ipcResultSchema(marketplaceEntriesSchema)
export type MarketplaceInstallIpcResult = z.infer<typeof marketplaceInstallIpcResultSchema>

const pluginSetEnabledIpcResultSchema = ipcResultSchema(marketplaceEntriesSchema)
export type PluginSetEnabledIpcResult = z.infer<typeof pluginSetEnabledIpcResultSchema>

/**
 * The local onboarding funnel. The renderer names an event and may pass a small
 * closed property set; the session id, clock and step are stamped in main.
 */
export { onboardingRecordRequestSchema }
export type OnboardingRecordRequest = z.infer<typeof onboardingRecordRequestSchema>

export const onboardingRecordResultSchema = ipcResultSchema(
  z.strictObject({ recorded: z.boolean() }),
)
export type OnboardingRecordResult = z.infer<typeof onboardingRecordResultSchema>

/** `onboarding:export` takes no arguments; it writes the whole local log to a chosen file. */
export const onboardingExportRequestSchema = z.void()
export const onboardingExportResultSchema = ipcResultSchema(
  z.strictObject({
    saved: z.boolean(),
    path: z.string().optional(),
    /** How many events the document held, even when nothing was written. */
    count: z.number().int().nonnegative(),
  }),
)
export type OnboardingExportResult = z.infer<typeof onboardingExportResultSchema>

/**
 * Source freshness: one bounded row per source, and a per-source Read now
 * that forces an immediate poll in main. The changed event fires only when
 * a state bucket changes, never per unchanged poll.
 */
export const sourcesFreshnessRequestSchema = z.strictObject({})
export const sourcesFreshnessResultSchema = ipcResultSchema(sourcesFreshnessSchema)
export type SourcesFreshnessResult = z.infer<typeof sourcesFreshnessResultSchema>
export const sourcesReadNowResultSchema = ipcResultSchema(sourcesFreshnessSchema)
export type SourcesReadNowResult = z.infer<typeof sourcesReadNowResultSchema>
export { sourceReadNowRequestSchema }
export type SourceReadNowRequest = z.infer<typeof sourceReadNowRequestSchema>
