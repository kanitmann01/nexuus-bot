import {
  type StudioJsonObject,
  type StudioPluginDraft,
  studioJsonObjectSchema,
  studioPluginDraftSchema,
} from '../../shared/studio'
import type { DraftFields } from './studio-shared'

/**
 * The Studio draft's validation, pure and separate from the form: the JSON
 * documents are parsed per text value, the remaining fields are checked on
 * their own schema, and the full draft schema runs only when a payload is sent.
 */

export interface Check {
  readonly code: string
  readonly message: string
}

export type DocKey = 'manifest' | 'widgetUi' | 'sample'

export const DOC_LABELS: Readonly<Record<DocKey, string>> = {
  manifest: 'Manifest',
  widgetUi: 'Widget UI',
  sample: 'Sample',
}

// Bounds mirrored from the Studio contract; the shared schemas enforce them on
// the way in, and these keep the renderer from sending a payload main refuses.
export const SUMMARY_MAX = 120
export const CHANGELOG_MAX = 4000
const TAG_MAX = 24
const TAGS_MAX = 8

// The draft's non-document fields validate on their own, so a keystroke in one
// of them never re-checks (or re-measures) the three documents.
const draftShapeSchema = studioPluginDraftSchema.omit({
  manifest: true,
  widgetUi: true,
  sample: true,
})

const FIELD_HINT: Readonly<Record<string, string>> = {
  id: 'Use lowercase letters, digits and single hyphens, for example "my-plugin".',
  name: 'Add a name of up to 80 characters.',
  version: 'Use a semver version such as 0.1.0.',
  summary: `Keep the summary to ${SUMMARY_MAX} characters or fewer.`,
  category: 'Add a category of up to 40 characters.',
  tags: `Add up to ${TAGS_MAX} tags of ${TAG_MAX} characters each.`,
  icon: 'Add an icon name of up to 40 characters.',
  license: 'Add a license of up to 40 characters.',
  manifest: 'The manifest must be a JSON object under 256 KiB.',
  widgetUi: 'The widget UI must be a JSON object under 256 KiB.',
  sample: 'The sample must be a JSON object under 256 KiB.',
}

export type DocumentCheck = {
  readonly value: StudioJsonObject | null
  readonly finding: Check | null
}

/** One schema issue in plain words; the field and the issue path decide the sentence. */
const plainIssue = (
  field: string,
  issue: { readonly code: string; readonly path: readonly PropertyKey[] },
): string => {
  if (field === 'tags' && issue.code === 'too_big') {
    // The array bound is reported on the array; the string bound on one tag.
    return issue.path.length > 1
      ? `Keep each tag to ${TAG_MAX} characters.`
      : `Use at most ${TAGS_MAX} tags.`
  }
  return FIELD_HINT[field] ?? 'Check this field.'
}

/** Parse one JSON document: a parse error and a non-object are separate findings. */
const parseDocument = (key: DocKey, text: string): DocumentCheck => {
  const label = DOC_LABELS[key]
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return {
      value: null,
      finding: {
        code: `${key}.json`,
        message: `${label} is not valid JSON. Check for a missing comma, quote or bracket.`,
      },
    }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      value: null,
      finding: { code: `${key}.object`, message: `${label} must be a JSON object.` },
    }
  }
  return { value: parsed as StudioJsonObject, finding: null }
}

/** Parse one document and hold it to the shared object schema (size included). */
export const checkDocument = (key: DocKey, text: string): DocumentCheck => {
  const parsed = parseDocument(key, text)
  if (parsed.finding !== null) return parsed
  const result = studioJsonObjectSchema.safeParse(parsed.value)
  if (result.success) return parsed
  return {
    value: parsed.value,
    finding: { code: key, message: FIELD_HINT[key] ?? 'Check this document.' },
  }
}

/** The non-document fields one check needs. */
export type FieldValues = Pick<
  DraftFields,
  'id' | 'name' | 'version' | 'summary' | 'category' | 'tagsText' | 'icon' | 'license'
>

/** The issues of the non-document fields, in plain words and de-duplicated. */
export const checkFieldIssues = (fields: FieldValues): Check[] => {
  const result = draftShapeSchema.safeParse({
    id: fields.id,
    name: fields.name,
    version: fields.version,
    summary: fields.summary,
    category: fields.category,
    tags: fields.tagsText
      .split(',')
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0),
    icon: fields.icon,
    license: fields.license,
  })
  return result.success
    ? []
    : result.error.issues.map((issue) => {
        const field = String(issue.path[0] ?? 'draft')
        return { code: field, message: plainIssue(field, issue) }
      })
}

/** Every finding once: the schema can report several issues for one field. */
export const mergeChecks = (
  documents: Readonly<Record<DocKey, DocumentCheck>>,
  fieldChecks: readonly Check[],
): Check[] => [
  ...new Map(
    [
      ...Object.values(documents).flatMap((document) =>
        document.finding === null ? [] : [document.finding],
      ),
      ...fieldChecks,
    ].map((check) => [`${check.code}\u0000${check.message}`, check]),
  ).values(),
]

/** The full draft, for the payload only: the document checks already ran. */
export const draftPayload = (
  fields: DraftFields,
  documents: Readonly<Record<DocKey, DocumentCheck>>,
): StudioPluginDraft | null => {
  const result = studioPluginDraftSchema.safeParse({
    id: fields.id,
    name: fields.name,
    version: fields.version,
    summary: fields.summary,
    category: fields.category,
    tags: fields.tagsText
      .split(',')
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0),
    icon: fields.icon,
    license: fields.license,
    manifest: documents.manifest.value ?? {},
    widgetUi: documents.widgetUi.value ?? {},
    sample: documents.sample.value ?? {},
  })
  return result.success ? result.data : null
}
