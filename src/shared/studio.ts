import { z } from 'zod'
import type { IpcResult } from './ipc-contract'

/**
 * Studio's contract: the plugins authored on this desk and the publications
 * queued for review. Every record is revisioned, so a write from a stale copy
 * is refused instead of silently replacing a newer one.
 */

/** The largest JSON document accepted for a manifest, widget or sample, in UTF-8 bytes. */
export const STUDIO_DOCUMENT_MAX_BYTES = 256 * 1024

/** A Studio plugin id: lowercase words joined by single hyphens. */
export const studioPluginIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'use lowercase letters, digits and single hyphens')

/** A semver version with an optional prerelease and build metadata. */
export const studioVersionSchema = z
  .string()
  .trim()
  .max(32)
  .regex(
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/,
    'use a semver version such as 0.1.0',
  )

const textEncoder = new TextEncoder()

const withinDocumentBudget = (value: Record<string, unknown>): boolean => {
  try {
    return textEncoder.encode(JSON.stringify(value)).length <= STUDIO_DOCUMENT_MAX_BYTES
  } catch {
    return false
  }
}

/** One JSON object the Studio form edits (manifest, widget UI or sample). */
export const studioJsonObjectSchema = z
  .record(z.string(), z.unknown())
  .refine(withinDocumentBudget, 'the document is larger than Studio accepts')

export type StudioJsonObject = z.infer<typeof studioJsonObjectSchema>

/** What the form owns; the store adds identity, timestamps and the revision. */
export const studioPluginDraftSchema = z.strictObject({
  id: studioPluginIdSchema,
  name: z.string().trim().min(1).max(80),
  version: studioVersionSchema,
  summary: z.string().trim().max(120),
  category: z.string().trim().min(1).max(40),
  tags: z.array(z.string().trim().min(1).max(24)).max(8),
  icon: z.string().trim().min(1).max(40),
  license: z.string().trim().min(1).max(40),
  manifest: studioJsonObjectSchema,
  widgetUi: studioJsonObjectSchema,
  sample: studioJsonObjectSchema,
})

export type StudioPluginDraft = z.infer<typeof studioPluginDraftSchema>

/** One authored plugin as the store keeps it. `revision` starts at 1 and grows on every write. */
export const studioPluginSchema = studioPluginDraftSchema.extend({
  revision: z.number().int().positive(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
})

export type StudioPlugin = z.infer<typeof studioPluginSchema>

/** One finding from the validator that guards installs. */
export const studioValidationFailureSchema = z.strictObject({
  code: z.string().trim().min(1).max(80),
  message: z.string().trim().min(1).max(500),
})

/** The validator's verdict over a manifest, widget and sample. */
export const studioValidationSchema = z.strictObject({
  ok: z.boolean(),
  failures: z.array(studioValidationFailureSchema).max(50),
})

export type StudioValidation = z.infer<typeof studioValidationSchema>

/** Pending review is the only state a submission starts in; decisions are final. */
export const studioPublicationStatusSchema = z.enum(['pending-review', 'approved', 'rejected'])

export type StudioPublicationStatus = z.infer<typeof studioPublicationStatusSchema>

/**
 * One queued publication. `submission` is the exact plugin revision that was
 * submitted, so editing or deleting the draft afterwards never changes what a
 * reviewer sees.
 */
export const studioPublicationSchema = z.strictObject({
  pendingId: z.string().trim().min(1).max(64),
  submission: studioPluginSchema,
  status: studioPublicationStatusSchema,
  changelog: z.string().trim().min(1).max(4000),
  validation: studioValidationSchema,
  /** The author's grant to distribute the submission; only a true grant is queued. */
  licenseGrant: z.literal(true),
  revision: z.number().int().positive(),
  createdAt: z.number().int().nonnegative(),
  decidedAt: z.number().int().nonnegative().nullable(),
  decisionReason: z.string().trim().max(2000).nullable(),
})

export type StudioPublication = z.infer<typeof studioPublicationSchema>

/** A rejection must say why; an approval needs nothing.
 * A plain object is used rather than a discriminated union so the reason is
 * structurally required only for the rejection. */
export const studioPublicationDecisionSchema = z.union([
  z.strictObject({ decision: z.literal('approve') }),
  z.strictObject({ decision: z.literal('reject'), reason: z.string().trim().min(1).max(2000) }),
])

export type StudioPublicationDecision = z.infer<typeof studioPublicationDecisionSchema>

export const studioListRequestSchema = z.strictObject({})

export const studioIdRequestSchema = z.strictObject({ id: studioPluginIdSchema })

export const studioCreateRequestSchema = z.strictObject({ draft: studioPluginDraftSchema })

/** An update never renames: the draft's id is the record it replaces. */
export const studioUpdateRequestSchema = z.strictObject({
  draft: studioPluginDraftSchema,
  revision: z.number().int().positive(),
})

export const studioDeleteRequestSchema = z.strictObject({
  id: studioPluginIdSchema,
  revision: z.number().int().positive(),
})

export const studioPublishRequestSchema = z.strictObject({
  id: studioPluginIdSchema,
  revision: z.number().int().positive(),
  changelog: z.string().trim().min(1).max(4000),
  licenseGrant: z.literal(true),
  validation: studioValidationSchema,
})

export const studioPublicationListRequestSchema = z.strictObject({})

export const studioPublicationIdRequestSchema = z.strictObject({
  pendingId: z.string().trim().min(1).max(64),
})

export const studioPublicationDecideRequestSchema = z.strictObject({
  pendingId: z.string().trim().min(1).max(64),
  revision: z.number().int().positive(),
  decision: studioPublicationDecisionSchema,
})

export type StudioIdRequest = z.infer<typeof studioIdRequestSchema>
export type StudioCreateRequest = z.infer<typeof studioCreateRequestSchema>
export type StudioUpdateRequest = z.infer<typeof studioUpdateRequestSchema>
export type StudioDeleteRequest = z.infer<typeof studioDeleteRequestSchema>
export type StudioPublishRequest = z.infer<typeof studioPublishRequestSchema>
export type StudioPublicationIdRequest = z.infer<typeof studioPublicationIdRequestSchema>
export type StudioPublicationDecideRequest = z.infer<typeof studioPublicationDecideRequestSchema>

/** Every data shape the Studio channels resolve with. */
export type StudioData =
  | { plugins: StudioPlugin[] }
  | { plugin: StudioPlugin }
  | { publications: StudioPublication[] }
  | { publication: StudioPublication }
  | { id: string; deleted: true }

export type StudioListResult = IpcResult<{ plugins: StudioPlugin[] }>
export type StudioGetResult = IpcResult<{ plugin: StudioPlugin }>
export type StudioDeleteResult = IpcResult<{ id: string; deleted: true }>
export type StudioPublicationListResult = IpcResult<{ publications: StudioPublication[] }>
export type StudioPublicationResult = IpcResult<{ publication: StudioPublication }>
