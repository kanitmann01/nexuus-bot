import { type JSX, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import type { IpcError } from '../../shared/ipc-contract'
import {
  type StudioJsonObject,
  type StudioPlugin,
  type StudioPluginDraft,
  studioJsonObjectSchema,
  studioPluginDraftSchema,
  studioPluginIdSchema,
} from '../../shared/studio'
import { BUTTON } from './control-styles'
import {
  bridgeFailure,
  CARD,
  type DraftFields,
  deleteStudioDraft,
  getStudioDraft,
  INNER,
  initialFields,
  MUTED,
  NEW_DRAFT_KEY,
  pluginDraftKey,
  sameFields,
  setStudioDraft,
} from './studio-shared'

/**
 * Authoring form for one Studio plugin: the eleven draft fields, the three JSON
 * documents, and the checks that stand between a draft and a write. It runs the
 * same `studioPluginDraftSchema` main enforces, so the renderer and the store
 * agree on what is valid before anything crosses the bridge.
 *
 * An unsaved draft is never lost silently: leaving the editor (Back or another
 * rail view) keeps it in this session's store, reopening restores it, and only
 * the typed confirm discards it.
 */

interface StudioEditorProps {
  readonly plugin: StudioPlugin | null
  /** The list control that opened the editor; focus returns there when it closes. */
  readonly originId: string
  readonly onClose: (focusId: string) => void
  readonly onSaved: () => void
  readonly onPublished: () => void
}

interface Check {
  readonly code: string
  readonly message: string
}

type DocKey = 'manifest' | 'widgetUi' | 'sample'

const DOC_LABELS: Readonly<Record<DocKey, string>> = {
  manifest: 'Manifest',
  widgetUi: 'Widget UI',
  sample: 'Sample',
}

// Bounds mirrored from the Studio contract; the shared schemas enforce them on
// the way in, and these keep the renderer from sending a payload main refuses.
const SUMMARY_MAX = 120
const CHANGELOG_MAX = 4000
const TAG_MAX = 24
const TAGS_MAX = 8

// The draft's non-document fields validate on their own, so a keystroke in one
// of them never re-checks (or re-measures) the three documents.
const draftShapeSchema = studioPluginDraftSchema.omit({
  manifest: true,
  widgetUi: true,
  sample: true,
})

const FIELD =
  'rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] disabled:opacity-50'
const TEXTAREA = `${FIELD} min-h-[120px] resize-y [font-family:var(--font-mono)]`
const LABEL = 'text-sm font-medium'
const ERROR = 'm-0 break-words text-xs text-[var(--bad)]'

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
const parseDocument = (
  key: DocKey,
  text: string,
): { readonly value: StudioJsonObject | null; readonly finding: Check | null } => {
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
const checkDocument = (
  key: DocKey,
  text: string,
): { readonly value: StudioJsonObject | null; readonly finding: Check | null } => {
  const parsed = parseDocument(key, text)
  if (parsed.finding !== null) return parsed
  const result = studioJsonObjectSchema.safeParse(parsed.value)
  if (result.success) return parsed
  return {
    value: parsed.value,
    finding: { code: key, message: FIELD_HINT[key] ?? 'Check this document.' },
  }
}

const describedBy = (id: string, error: string | null): string | undefined =>
  error === null ? undefined : `${id}-error`

/** The ids a control describes itself by: its counters, then its error. */
const describedByAll = (
  id: string,
  error: string | null,
  ...extra: string[]
): string | undefined => {
  const ids = error === null ? extra : [...extra, `${id}-error`]
  return ids.length === 0 ? undefined : ids.join(' ')
}

function Field(props: {
  readonly id: string
  readonly label: string
  readonly error: string | null
  readonly errorCode?: string | undefined
  readonly hint?: ReactNode
  readonly children: ReactNode
}): JSX.Element {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={props.id} className={LABEL}>
        {props.label}
      </label>
      {props.children}
      {props.hint}
      {props.error === null ? null : (
        <p
          id={`${props.id}-error`}
          role="alert"
          data-error-code={props.errorCode}
          className={ERROR}
        >
          {props.error}
        </p>
      )}
    </div>
  )
}

/**
 * Edit or create one plugin. Save never renames an existing record (its id is
 * locked), a stale revision opens a banner instead of overwriting, and publish
 * is only reachable once every check passes, the saved copy has no unsaved
 * edits, a changelog is written and the license grant is ticked.
 */
export function StudioEditor(props: StudioEditorProps): JSX.Element {
  const { plugin, originId } = props
  // Read once for the initial state. A restored draft keeps its text, but when
  // the saved record already holds the draft's fields the record's revision
  // wins, so a stale draft cannot cause a false conflict.
  const openingKey = plugin === null ? NEW_DRAFT_KEY : pluginDraftKey(plugin.id)
  const openingDraft = getStudioDraft(openingKey)
  const openingFields = initialFields(plugin)
  const draftMatchesRecord =
    openingDraft !== null && plugin !== null && sameFields(openingDraft.fields, openingFields)
  const [draftKey, setDraftKey] = useState(openingKey)
  const [fields, setFields] = useState<DraftFields>(openingDraft?.fields ?? openingFields)
  const [revision, setRevision] = useState<number | null>(
    draftMatchesRecord ? plugin.revision : (openingDraft?.revision ?? plugin?.revision ?? null),
  )
  const [changelog, setChangelog] = useState(openingDraft?.changelog ?? '')
  const [grant, setGrant] = useState(openingDraft?.grant ?? false)
  const [restored] = useState(() => {
    if (openingDraft === null) return false
    if (draftMatchesRecord && openingDraft.changelog === '' && !openingDraft.grant) {
      deleteStudioDraft(openingKey)
      return false
    }
    return true
  })
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set())
  const [submitted, setSubmitted] = useState(false)
  const [saveBusy, setSaveBusy] = useState(false)
  const [publishBusy, setPublishBusy] = useState(false)
  const [saveError, setSaveError] = useState<IpcError | null>(null)
  const [idError, setIdError] = useState<string | null>(null)
  const [publishError, setPublishError] = useState<IpcError | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [publishNotice, setPublishNotice] = useState<string | null>(null)
  const [stale, setStale] = useState<{ readonly message: string } | null>(null)
  const [confirm, setConfirm] = useState<{
    readonly kind: 'stale' | 'draft'
    readonly text: string
  } | null>(null)
  const [reloadError, setReloadError] = useState<IpcError | null>(null)
  const baseline = useRef(openingFields)
  const baselineChangelog = useRef('')
  const baselineGrant = useRef(false)
  const savedRevision = useRef(plugin?.revision ?? null)
  const staleMessage = useRef<HTMLParagraphElement>(null)

  const update = (patch: Partial<DraftFields>): void =>
    setFields((current) => ({ ...current, ...patch }))
  const fieldsDirty = !sameFields(fields, baseline.current)
  // The publish inputs are unsaved work too, but they do not gate Publish: they
  // are what Publish sends. Only the plugin fields have a saved counterpart.
  const formDirty =
    fieldsDirty || changelog !== baselineChangelog.current || grant !== baselineGrant.current

  // The latest values for the unmount cleanup: a cleanup closure would hold
  // the render that registered it, one render behind the last edit.
  const latest = useRef({ fields, revision, changelog, grant, dirty: formDirty })
  latest.current = { fields, revision, changelog, grant, dirty: formDirty }
  useEffect(
    () => () => {
      const snapshot = latest.current
      if (snapshot.dirty) {
        setStudioDraft(draftKey, {
          fields: snapshot.fields,
          revision: snapshot.revision,
          changelog: snapshot.changelog,
          grant: snapshot.grant,
        })
      }
    },
    [draftKey],
  )
  useEffect(() => {
    if (!formDirty) deleteStudioDraft(draftKey)
  }, [formDirty, draftKey])
  useEffect(() => {
    if (!formDirty) return undefined
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [formDirty])
  useEffect(() => {
    if (stale !== null) staleMessage.current?.focus()
  }, [stale])
  useEffect(() => {
    if (stale === null) setReloadError(null)
  }, [stale])

  const tags = fields.tagsText
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0)
  // Parsed and schema-checked per text value: each document can be 256 KiB, so
  // a keystroke in another field must not re-parse or re-measure all three.
  const manifestDocument = useMemo(
    () => checkDocument('manifest', fields.manifestText),
    [fields.manifestText],
  )
  const widgetUiDocument = useMemo(
    () => checkDocument('widgetUi', fields.widgetUiText),
    [fields.widgetUiText],
  )
  const sampleDocument = useMemo(
    () => checkDocument('sample', fields.sampleText),
    [fields.sampleText],
  )
  const documents = {
    manifest: manifestDocument,
    widgetUi: widgetUiDocument,
    sample: sampleDocument,
  }
  const fieldChecks = useMemo<Check[]>(() => {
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
  }, [
    fields.id,
    fields.name,
    fields.version,
    fields.summary,
    fields.category,
    fields.tagsText,
    fields.icon,
    fields.license,
  ])
  // One finding per code and message: the schema can report several issues for
  // one field and the verdict list should not repeat them.
  const checks: Check[] = [
    ...new Map(
      [
        ...Object.values(documents).flatMap((document) =>
          document.finding === null ? [] : [document.finding],
        ),
        ...fieldChecks,
      ].map((check) => [`${check.code}\u0000${check.message}`, check]),
    ).values(),
  ]
  const checksPass = checks.length === 0
  /** The full draft, for the payload only: the expensive document check ran above. */
  const draftPayload = (): StudioPluginDraft | null => {
    const result = studioPluginDraftSchema.safeParse({
      id: fields.id,
      name: fields.name,
      version: fields.version,
      summary: fields.summary,
      category: fields.category,
      tags,
      icon: fields.icon,
      license: fields.license,
      manifest: documents.manifest.value ?? {},
      widgetUi: documents.widgetUi.value ?? {},
      sample: documents.sample.value ?? {},
    })
    return result.success ? result.data : null
  }
  const idLocked = plugin !== null || revision !== null
  const rowFocusId =
    plugin !== null
      ? `studio-edit-${plugin.id}`
      : revision !== null
        ? `studio-edit-${fields.id}`
        : originId

  const touch = (field: string): void => setTouched((current) => new Set([...current, field]))
  const visible = (field: string): boolean => submitted || touched.has(field)
  const fieldError = (field: string): string | null => {
    if (!visible(field)) return null
    const document = documents[field as DocKey]
    if (document?.finding) return document.finding.message
    return checks.find((check) => check.code === field)?.message ?? null
  }
  const idFieldError = idError ?? fieldError('id')

  const changelogLength = changelog.trim().length
  const changelogError =
    changelogLength > CHANGELOG_MAX ? `Keep the changelog to ${CHANGELOG_MAX} characters.` : null

  const handleSaveError = (error: IpcError): void => {
    if (error.code === 'STUDIO_DUPLICATE_ID') {
      setIdError(error.message)
      return
    }
    if (error.code === 'STUDIO_REVISION_CONFLICT') {
      setStale({ message: error.message })
      return
    }
    setSaveError(error)
  }

  const save = async (): Promise<void> => {
    if (saveBusy || publishBusy) return
    setSubmitted(true)
    setSaveError(null)
    setIdError(null)
    setNotice(null)
    const payload = draftPayload()
    if (!checksPass || payload === null) return
    setSaveBusy(true)
    try {
      const result =
        revision === null
          ? await window.desk.createStudioPlugin({ draft: payload })
          : await window.desk.updateStudioPlugin({ draft: payload, revision })
      if (!result.ok) {
        handleSaveError(result.error)
        return
      }
      const saved = result.data.plugin
      deleteStudioDraft(draftKey)
      setDraftKey(pluginDraftKey(saved.id))
      setFields(initialFields(saved))
      baseline.current = initialFields(saved)
      savedRevision.current = saved.revision
      setRevision(saved.revision)
      setStale(null)
      setNotice(`Saved as revision ${saved.revision}.`)
      props.onSaved()
    } catch {
      handleSaveError(bridgeFailure)
    } finally {
      setSaveBusy(false)
    }
  }

  const reload = async (): Promise<void> => {
    setReloadError(null)
    try {
      const result = await window.desk.getStudioPlugin({ id: fields.id })
      if (!result.ok) {
        setReloadError(result.error)
        return
      }
      const fresh = result.data.plugin
      deleteStudioDraft(draftKey)
      setDraftKey(pluginDraftKey(fresh.id))
      setFields(initialFields(fresh))
      baseline.current = initialFields(fresh)
      savedRevision.current = fresh.revision
      setRevision(fresh.revision)
      setStale(null)
      setConfirm(null)
      setSubmitted(false)
      setTouched(new Set())
      props.onSaved()
      document.getElementById('studio-name')?.focus()
    } catch {
      setReloadError(bridgeFailure)
    }
  }

  const discardDraft = (): void => {
    deleteStudioDraft(draftKey)
    setFields(baseline.current)
    setChangelog(baselineChangelog.current)
    setGrant(baselineGrant.current)
    setRevision(savedRevision.current)
    setTouched(new Set())
    setSubmitted(false)
    setConfirm(null)
    setStale(null)
    setReloadError(null)
    document.getElementById('studio-name')?.focus()
  }

  /** Close the typed confirm and put focus back on the button that opened it. */
  const closeConfirm = (): void => {
    const opener = confirm?.kind === 'stale' ? 'studio-discard' : 'studio-discard-draft'
    setConfirm(null)
    document.getElementById(opener)?.focus()
  }

  const publish = async (): Promise<void> => {
    if (saveBusy || publishBusy) return
    const payload = draftPayload()
    if (
      !checksPass ||
      fieldsDirty ||
      revision === null ||
      changelogLength === 0 ||
      changelogError !== null ||
      !grant ||
      payload === null
    ) {
      return
    }
    setPublishBusy(true)
    setPublishError(null)
    setPublishNotice(null)
    try {
      const result = await window.desk.publishStudioPlugin({
        id: payload.id,
        revision,
        changelog: changelog.trim(),
        licenseGrant: true,
        validation: { ok: true, failures: [] },
      })
      if (result.ok) {
        setStale(null)
        setPublishNotice(
          `Submitted as ${result.data.publication.pendingId}. A reviewer decides before it reaches any catalog. This desk keeps its authored copy.`,
        )
        setChangelog('')
        setGrant(false)
        baselineChangelog.current = ''
        baselineGrant.current = false
        props.onPublished()
      } else if (result.error.code === 'STUDIO_REVISION_CONFLICT') {
        setStale({ message: result.error.message })
      } else setPublishError(result.error)
    } catch {
      setPublishError(bridgeFailure)
    } finally {
      setPublishBusy(false)
    }
  }

  const canPublish =
    checksPass &&
    !fieldsDirty &&
    revision !== null &&
    changelogLength > 0 &&
    changelogError === null &&
    grant &&
    !publishBusy

  const inFlight = saveBusy || publishBusy

  return (
    <fieldset
      aria-label="Plugin editor"
      disabled={inFlight}
      className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="m-0 break-words text-base font-semibold">
          {plugin === null && revision === null ? 'New plugin' : `Edit ${baseline.current.name}`}
        </h2>
        <span className={MUTED}>
          {formDirty ? 'Unsaved edits · ' : ''}
          {revision === null ? 'Not saved yet' : `Revision ${revision}`}
        </span>
      </div>
      {restored ? (
        <p role="status" className={MUTED}>
          Unsaved draft restored.
        </p>
      ) : null}
      {inFlight ? (
        <p role="status" className={MUTED}>
          {saveBusy ? 'Saving the plugin…' : 'Publishing for review…'}
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field
          id="studio-id"
          label="Id"
          error={idFieldError}
          errorCode={idError === null ? undefined : 'STUDIO_DUPLICATE_ID'}
        >
          <input
            id="studio-id"
            value={fields.id}
            disabled={idLocked}
            onChange={(event) => {
              const value = event.target.value
              update({ id: value })
              // A server refusal belongs to the value it refused.
              if (studioPluginIdSchema.safeParse(value).success) setIdError(null)
            }}
            onBlur={() => touch('id')}
            aria-invalid={idFieldError !== null}
            aria-describedby={describedBy('studio-id', idFieldError)}
            className={FIELD}
          />
        </Field>
        <Field id="studio-name" label="Name" error={fieldError('name')}>
          <input
            id="studio-name"
            value={fields.name}
            onChange={(event) => update({ name: event.target.value })}
            onBlur={() => touch('name')}
            aria-invalid={fieldError('name') !== null}
            aria-describedby={describedBy('studio-name', fieldError('name'))}
            className={FIELD}
          />
        </Field>
        <Field id="studio-version" label="Version" error={fieldError('version')}>
          <input
            id="studio-version"
            value={fields.version}
            onChange={(event) => update({ version: event.target.value })}
            onBlur={() => touch('version')}
            aria-invalid={fieldError('version') !== null}
            aria-describedby={describedBy('studio-version', fieldError('version'))}
            className={FIELD}
          />
        </Field>
        <Field
          id="studio-summary"
          label="Summary"
          error={fieldError('summary')}
          hint={
            <p id="studio-summary-count" className={MUTED}>
              {fields.summary.trim().length}/{SUMMARY_MAX}
            </p>
          }
        >
          <input
            id="studio-summary"
            value={fields.summary}
            onChange={(event) => update({ summary: event.target.value })}
            onBlur={() => touch('summary')}
            aria-invalid={fieldError('summary') !== null}
            aria-describedby={describedByAll(
              'studio-summary',
              fieldError('summary'),
              'studio-summary-count',
            )}
            className={FIELD}
          />
        </Field>
        <Field id="studio-category" label="Category" error={fieldError('category')}>
          <input
            id="studio-category"
            value={fields.category}
            onChange={(event) => update({ category: event.target.value })}
            onBlur={() => touch('category')}
            aria-invalid={fieldError('category') !== null}
            aria-describedby={describedBy('studio-category', fieldError('category'))}
            className={FIELD}
          />
        </Field>
        <Field id="studio-tags" label="Tags (comma separated)" error={fieldError('tags')}>
          <input
            id="studio-tags"
            value={fields.tagsText}
            onChange={(event) => update({ tagsText: event.target.value })}
            onBlur={() => touch('tags')}
            aria-invalid={fieldError('tags') !== null}
            aria-describedby={describedBy('studio-tags', fieldError('tags'))}
            className={FIELD}
          />
        </Field>
        <Field id="studio-icon" label="Icon" error={fieldError('icon')}>
          <input
            id="studio-icon"
            value={fields.icon}
            onChange={(event) => update({ icon: event.target.value })}
            onBlur={() => touch('icon')}
            aria-invalid={fieldError('icon') !== null}
            aria-describedby={describedBy('studio-icon', fieldError('icon'))}
            className={FIELD}
          />
        </Field>
        <Field id="studio-license" label="License" error={fieldError('license')}>
          <input
            id="studio-license"
            value={fields.license}
            onChange={(event) => update({ license: event.target.value })}
            onBlur={() => touch('license')}
            aria-invalid={fieldError('license') !== null}
            aria-describedby={describedBy('studio-license', fieldError('license'))}
            className={FIELD}
          />
        </Field>
      </div>

      <Field id="studio-manifest" label="Manifest (JSON)" error={fieldError('manifest')}>
        <textarea
          id="studio-manifest"
          value={fields.manifestText}
          spellCheck={false}
          onChange={(event) => update({ manifestText: event.target.value })}
          onBlur={() => touch('manifest')}
          aria-invalid={fieldError('manifest') !== null}
          aria-describedby={describedBy('studio-manifest', fieldError('manifest'))}
          className={TEXTAREA}
        />
      </Field>
      <Field id="studio-widget-ui" label="Widget UI (JSON)" error={fieldError('widgetUi')}>
        <textarea
          id="studio-widget-ui"
          value={fields.widgetUiText}
          spellCheck={false}
          onChange={(event) => update({ widgetUiText: event.target.value })}
          onBlur={() => touch('widgetUi')}
          aria-invalid={fieldError('widgetUi') !== null}
          aria-describedby={describedBy('studio-widget-ui', fieldError('widgetUi'))}
          className={TEXTAREA}
        />
      </Field>
      <Field id="studio-sample" label="Sample (JSON)" error={fieldError('sample')}>
        <textarea
          id="studio-sample"
          value={fields.sampleText}
          spellCheck={false}
          onChange={(event) => update({ sampleText: event.target.value })}
          onBlur={() => touch('sample')}
          aria-invalid={fieldError('sample') !== null}
          aria-describedby={describedBy('studio-sample', fieldError('sample'))}
          className={TEXTAREA}
        />
      </Field>

      <section aria-label="Checks" className={INNER}>
        <h3 className="m-0 text-sm font-semibold">Checks</h3>
        {checks.length === 0 ? (
          <p className="m-0 mt-1 text-sm text-[var(--text-2)]">Every check passes.</p>
        ) : (
          <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
            {checks.map((check) => (
              <li
                key={`${check.code}-${check.message}`}
                className="break-words text-sm text-[var(--text-2)]"
              >
                <span className="text-[var(--muted)]">{check.code}</span>: {check.message}
              </li>
            ))}
          </ul>
        )}
      </section>

      {stale === null ? null : (
        <section aria-label="Stale revision" className={INNER}>
          <p
            ref={staleMessage}
            role="alert"
            tabIndex={-1}
            data-error-code="STUDIO_REVISION_CONFLICT"
            className="m-0 break-words text-sm text-[var(--text-2)]"
          >
            {stale.message}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              id="studio-discard"
              type="button"
              className={BUTTON}
              aria-expanded={confirm?.kind === 'stale'}
              aria-controls={confirm?.kind === 'stale' ? 'studio-confirm-discard' : undefined}
              onClick={() => setConfirm({ kind: 'stale', text: '' })}
            >
              Discard edits and reload
            </button>
            <button
              type="button"
              className={BUTTON}
              onClick={() => {
                setStale(null)
                setReloadError(null)
                setConfirm(null)
                document.getElementById('studio-name')?.focus()
              }}
            >
              Keep editing
            </button>
          </div>
          {reloadError === null ? null : (
            <p role="alert" data-error-code={reloadError.code} className={ERROR}>
              {reloadError.message}
            </p>
          )}
        </section>
      )}

      {confirm === null ? null : (
        <section
          id="studio-confirm-discard"
          aria-label="Confirm discard"
          className={INNER}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            closeConfirm()
          }}
        >
          <p className="m-0 text-sm text-[var(--text-2)]">
            {confirm.kind === 'stale'
              ? 'Reload this plugin from the store? The edits here will be discarded.'
              : 'Discard the unsaved edits?'}
          </p>
          <label htmlFor="studio-discard-confirm" className={`${LABEL} mt-2 block`}>
            Type "discard" to confirm
          </label>
          <input
            id="studio-discard-confirm"
            value={confirm.text}
            onChange={(event) => setConfirm({ kind: confirm.kind, text: event.target.value })}
            className={`${FIELD} mt-1`}
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              className={BUTTON}
              disabled={confirm.text !== 'discard'}
              onClick={() => (confirm.kind === 'stale' ? void reload() : discardDraft())}
            >
              {confirm.kind === 'stale' ? 'Reload plugin' : 'Discard edits'}
            </button>
            <button type="button" className={BUTTON} onClick={closeConfirm}>
              Cancel
            </button>
          </div>
        </section>
      )}

      <section aria-label="Publish for review" className={`${CARD} flex flex-col gap-2`}>
        <h3 className="m-0 text-sm font-semibold">Publish for review</h3>
        <label htmlFor="studio-changelog" className={LABEL}>
          Changelog
        </label>
        <textarea
          id="studio-changelog"
          value={changelog}
          onChange={(event) => setChangelog(event.target.value)}
          aria-invalid={changelogError !== null}
          aria-describedby={describedByAll(
            'studio-changelog',
            changelogError,
            'studio-changelog-count',
          )}
          className={TEXTAREA}
          rows={3}
        />
        <p id="studio-changelog-count" className={MUTED}>
          {changelogLength}/{CHANGELOG_MAX}
        </p>
        {changelogError === null ? null : (
          <p id="studio-changelog-error" role="alert" className={ERROR}>
            {changelogError}
          </p>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={grant}
            onChange={(event) => setGrant(event.target.checked)}
          />
          I grant this desk the license to distribute this plugin
        </label>
        <button
          type="button"
          className={`${BUTTON} self-start`}
          disabled={!canPublish}
          onClick={() => void publish()}
        >
          Publish for review
        </button>
        {fieldsDirty ? <p className={MUTED}>Save your changes before publishing.</p> : null}
        {publishError === null ? null : (
          <p role="alert" data-error-code={publishError.code} className={ERROR}>
            {publishError.message}
          </p>
        )}
        {publishNotice === null ? null : (
          <p role="status" className="m-0 break-words text-sm text-[var(--text-2)]">
            {publishNotice}
          </p>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={BUTTON} disabled={saveBusy} onClick={() => void save()}>
          Save plugin
        </button>
        <button
          type="button"
          className={BUTTON}
          disabled={inFlight}
          onClick={() => props.onClose(rowFocusId)}
        >
          Back to plugins
        </button>
        {formDirty ? (
          <button
            id="studio-discard-draft"
            type="button"
            className={BUTTON}
            aria-expanded={confirm?.kind === 'draft'}
            aria-controls={confirm?.kind === 'draft' ? 'studio-confirm-discard' : undefined}
            onClick={() => setConfirm({ kind: 'draft', text: '' })}
          >
            Discard draft
          </button>
        ) : null}
        {notice === null ? null : (
          <p role="status" className={MUTED}>
            {notice}
          </p>
        )}
      </div>
      {saveError === null ? null : (
        <p role="alert" data-error-code={saveError.code} className={ERROR}>
          {saveError.message}
        </p>
      )}
    </fieldset>
  )
}
