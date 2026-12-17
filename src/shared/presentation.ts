import { z } from 'zod'
import type { IpcResult } from './ipc-contract'

export const PRESENTATION_KINDS = ['workbook', 'calendar'] as const
export const PRESENTATION_PURPOSES = ['decision', 'status', 'working-session'] as const
export const PRESENTATION_EVIDENCE_LIMIT = 4
export const PRESENTATION_TEXT_CAP = { title: 72, audience: 52, context: 154, nextStep: 132 }

export const PRESENTATION_KIND_LABELS = { workbook: 'Workbook', calendar: 'Calendar' } as const
export const PRESENTATION_PURPOSE_LABELS = {
  decision: 'Make a decision',
  status: 'Share a status update',
  'working-session': 'Prepare a working session',
} as const

const kind = z.enum(PRESENTATION_KINDS)
const purpose = z.enum(PRESENTATION_PURPOSES)
const id = z.uuid()
export type PresentationKind = z.infer<typeof kind>
export type PresentationPurpose = z.infer<typeof purpose>

/** Text is never interpreted as markup or a URL. Normalize edits and source excerpts alike. */
export const cleanSlideText = (value: string): string =>
  Array.from(value, (character) => {
    const code = character.charCodeAt(0)
    if (code < 32 || (code >= 127 && code <= 159)) return ' '
    // Strip formatting overrides that could disguise a title, filename or citation.
    if (
      code === 0x061c ||
      code === 0x200b ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    )
      return ''
    return character
  })
    .join('')
    .replace(/\s+/gu, ' ')
    .trim()

const slideText = (max: number, min = 1) =>
  z.string().max(max).transform(cleanSlideText).pipe(z.string().min(min).max(max))

/** Owner wording only. Intentionally incomplete briefs can be resumed. */
export const presentationWordingSchema = z
  .strictObject({
    title: slideText(PRESENTATION_TEXT_CAP.title, 0),
    audience: slideText(PRESENTATION_TEXT_CAP.audience, 0),
    purpose,
    context: slideText(PRESENTATION_TEXT_CAP.context, 0).optional(),
    nextStep: slideText(PRESENTATION_TEXT_CAP.nextStep, 0).optional(),
  })
  .refine(({ title, audience, context, nextStep }) =>
    Boolean(title || audience || context || nextStep),
  )
export type PresentationWording = z.infer<typeof presentationWordingSchema>

export const savedPresentationDraftSchema = z.strictObject({
  version: z.literal(1),
  revision: id,
  wording: presentationWordingSchema,
})
export type SavedPresentationDraft = z.infer<typeof savedPresentationDraftSchema>

export const getSavedPresentationDraftSchema = z.strictObject({})
export const savePresentationDraftSchema = z.strictObject({
  expectedRevision: id.nullable(),
  wording: presentationWordingSchema,
})
export type SavePresentationDraft = z.infer<typeof savePresentationDraftSchema>
export const discardSavedPresentationDraftSchema = z.strictObject({ expectedRevision: id })
export type DiscardSavedPresentationDraft = z.infer<typeof discardSavedPresentationDraftSchema>
export type GetSavedPresentationDraftResult = IpcResult<SavedPresentationDraft | null>
export type SavePresentationDraftResult = IpcResult<SavedPresentationDraft>
export type DiscardSavedPresentationDraftResult = IpcResult<{ discarded: true }>

export const presentationLoadSchema = z.strictObject({
  kinds: z
    .array(kind)
    .min(1)
    .max(2)
    .refine((list) => new Set(list).size === list.length),
})
export type PresentationLoad = z.infer<typeof presentationLoadSchema>

const workbookDetails = z.strictObject({
  type: z.literal('workbook'),
  stage: z.string().max(28).nullable(),
  region: z.string().max(26).nullable(),
  amount: z.string().max(32).nullable(),
  close: z.string().max(26).nullable(),
})
const calendarDetails = z.strictObject({
  type: z.literal('calendar'),
  day: z.string().min(1).max(32),
  time: z.string().min(1).max(38),
})

export const presentationEvidenceSchema = z.strictObject({
  id,
  title: z.string().min(1).max(78),
  fileName: z.string().min(1).max(72),
  locator: z.string().min(1).max(66),
  details: z.discriminatedUnion('type', [workbookDetails, calendarDetails]),
  sample: z.boolean(),
  excerpt: z.boolean(),
})
export type PresentationEvidence = z.infer<typeof presentationEvidenceSchema>

export interface PresentationEvidenceGroup {
  kind: PresentationKind
  state: 'ready' | 'missing' | 'unavailable' | 'empty' | 'paused'
  /** Available records; only the first bounded set of choices is ever displayed. */
  available: number
  items: PresentationEvidence[]
}

export interface PresentationSelection {
  id: string
  capturedAt: number
  groups: PresentationEvidenceGroup[]
}

export const presentationBriefSchema = z.strictObject({
  title: slideText(PRESENTATION_TEXT_CAP.title),
  audience: slideText(PRESENTATION_TEXT_CAP.audience),
  purpose,
})
export type PresentationBrief = z.infer<typeof presentationBriefSchema>

export const presentationBuildSchema = presentationBriefSchema.extend({
  selectionId: id,
  evidenceIds: z
    .array(id)
    .min(1)
    .max(PRESENTATION_EVIDENCE_LIMIT)
    .refine((list) => new Set(list).size === list.length),
})
export type PresentationBuild = z.infer<typeof presentationBuildSchema>

export const presentationEditsSchema = z.strictObject({
  title: slideText(PRESENTATION_TEXT_CAP.title),
  context: slideText(PRESENTATION_TEXT_CAP.context, 0),
  nextStep: slideText(PRESENTATION_TEXT_CAP.nextStep),
})
export type PresentationEdits = z.infer<typeof presentationEditsSchema>

export interface PresentationDraft {
  id: string
  capturedAt: number
  brief: PresentationBrief
  evidence: PresentationEvidence[]
  edits: PresentationEdits
}

export const presentationReviewSchema = z.strictObject({
  draftId: id,
  edits: presentationEditsSchema,
  reviewed: z.literal(true),
})
export type PresentationReview = z.infer<typeof presentationReviewSchema>

export const presentationExportSchema = z.strictObject({ approvalId: id })
export type PresentationExport = z.infer<typeof presentationExportSchema>
export type PresentationExportOutcome = { saved: false } | { saved: true; fileName: string }

export const presentationDiscardSchema = z.strictObject({ selectionId: id })
export type PresentationDiscard = z.infer<typeof presentationDiscardSchema>

export type PresentationLoadResult = IpcResult<PresentationSelection>
export type PresentationBuildResult = IpcResult<PresentationDraft>
export type PresentationReviewResult = IpcResult<{ approvalId: string }>
export type PresentationExportResult = IpcResult<PresentationExportOutcome>
export type PresentationDiscardResult = IpcResult<{ discarded: boolean }>
