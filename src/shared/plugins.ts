import { z } from 'zod'

/**
 * The plugin contract shared by main, preload and renderer.
 *
 * Plugin ids, versions and card elements cross the IPC bridge, so each one is
 * bounded here once. The main process still re-validates every payload: a
 * renderer is not a trusted source just because it compiled against this file.
 */

/** A plugin id is a path fragment in the registry, so it is a safe slug. */
export const pluginIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, 'a plugin id is a lowercase slug')

/** A release version is a path fragment too: no separators, no dot-segments. */
export const pluginVersionSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[0-9A-Za-z][0-9A-Za-z.+_-]*$/, 'a version is a safe path fragment')

export const PLUGIN_ELEMENT_KINDS = [
  'metric',
  'text',
  'delta',
  'progress',
  'list',
  'table',
  'sparkline',
  'status',
  'timeline',
  'checklist',
] as const

export const pluginElementKindSchema = z.enum(PLUGIN_ELEMENT_KINDS)

/**
 * One rendered card element. The ten kinds share a small envelope and each
 * carries its own extra keys, so the shape stays open but the kind is closed:
 * the renderer draws only what this list names.
 */
export const pluginCardElementSchema = z
  .object({ kind: pluginElementKindSchema })
  .catchall(z.unknown())

export type PluginCardElement = z.infer<typeof pluginCardElementSchema>

export const PLUGIN_SOURCE_STATES = ['ok', 'stale', 'blank', 'coarse', 'partial'] as const

export const pluginSourceStateSchema = z.enum(PLUGIN_SOURCE_STATES)

export type PluginSourceState = z.infer<typeof pluginSourceStateSchema>

/** What the source read: honest state plus the one sentence a card shows. */
export const pluginSourceStatusSchema = z.object({
  type: z.string(),
  state: pluginSourceStateSchema,
  reason: z.string(),
  human: z.string(),
  checkedAt: z.string(),
  file: z.string().optional(),
})

export type PluginSourceStatus = z.infer<typeof pluginSourceStatusSchema>

/** The card one run produced: bound elements and the source that fed them. */
export const pluginRunResultSchema = z.object({
  pluginId: pluginIdSchema,
  version: pluginVersionSchema,
  state: pluginSourceStateSchema,
  cause: z.string(),
  checkedAt: z.string(),
  elements: z.array(pluginCardElementSchema),
  source: pluginSourceStatusSchema,
})

export type PluginRunResult = z.infer<typeof pluginRunResultSchema>

/** One reason a plugin is not eligible, in the Python policy vocabulary. */
export const pluginEligibilityReasonSchema = z.object({
  code: z.string(),
  message: z.string(),
})

export type PluginEligibilityReason = z.infer<typeof pluginEligibilityReasonSchema>

/** One installed plugin as the renderer sees it. */
export const pluginSummarySchema = z.object({
  id: pluginIdSchema,
  name: z.string(),
  version: pluginVersionSchema,
  publisher: z.string(),
  category: z.string(),
  enabled: z.boolean(),
  eligible: z.boolean(),
  reasons: z.array(pluginEligibilityReasonSchema),
})

export type PluginSummary = z.infer<typeof pluginSummarySchema>

export const pluginListRequestSchema = z.void()
export const pluginSummariesSchema = z.array(pluginSummarySchema)

export const pluginRunRequestSchema = z.strictObject({ pluginId: pluginIdSchema })

export type PluginRunRequest = z.infer<typeof pluginRunRequestSchema>
