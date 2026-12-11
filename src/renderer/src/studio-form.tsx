import { type JSX, type ReactNode, useState } from 'react'
import type { IpcError } from '../../shared/ipc-contract'
import {
  type StudioJsonObject,
  type StudioPlugin,
  studioPluginDraftSchema,
} from '../../shared/studio'
import { BUTTON } from './control-styles'

/**
 * Authoring form for one Studio plugin: the eleven draft fields, the three JSON
 * documents, and the checks that stand between a draft and a write. It runs the
 * same `studioPluginDraftSchema` main enforces, so the renderer and the store
 * agree on what is valid before anything crosses the bridge.
 */

interface StudioEditorProps {
  readonly plugin: StudioPlugin | null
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

const bridgeFailure: IpcError = {
  code: 'INTERNAL',
  message: 'The main process did not respond.',
}

const FIELD =
  'rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] disabled:opacity-50'
const TEXTAREA = `${FIELD} min-h-[120px] resize-y [font-family:var(--font-mono)]`
const LABEL = 'text-sm font-medium'
const ERROR = 'm-0 text-xs text-[var(--bad)]'
const MUTED = 'm-0 text-xs text-[var(--muted)]'
const CARD = 'rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-5 py-4'
const INNER = 'rounded-[var(--r-card)] border border-[var(--rule)] bg-[var(--surface)] px-4 py-3'

const FIELD_HINT: Readonly<Record<string, string>> = {
  id: 'Use lowercase letters, digits and single hyphens, for example "my-plugin".',
  name: 'Add a name of up to 80 characters.',
  version: 'Use a semver version such as 0.1.0.',
  summary: 'Keep the summary to 120 characters or fewer.',
  category: 'Add a category of up to 40 characters.',
  tags: 'Add up to 8 tags of 24 characters each.',
  icon: 'Add an icon name of up to 40 characters.',
  license: 'Add a license of up to 40 characters.',
  manifest: 'The manifest must be a JSON object under 256 KiB.',
  widgetUi: 'The widget UI must be a JSON object under 256 KiB.',
  sample: 'The sample must be a JSON object under 256 KiB.',
}

/** One schema issue in plain words; the field decides the sentence. */
const plainIssue = (field: string, issue: { readonly code: string }): string => {
  if (field === 'tags' && issue.code === 'too_big') return 'Use at most 8 tags.'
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

const describedBy = (id: string, error: string | null): string | undefined =>
  error === null ? undefined : `${id}-error`

function Field(props: {
  readonly id: string
  readonly label: string
  readonly error: string | null
  readonly errorCode?: string | undefined
  readonly hint?: ReactNode
  readonly children: ReactNode
}): JSX.Element {
  return (
    <div className="flex flex-col gap-1">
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
 * is only reachable once every check passes, a changelog is written and the
 * license grant is ticked.
 */
export function StudioEditor(props: StudioEditorProps): JSX.Element {
  const { plugin } = props
  const [id, setId] = useState(plugin?.id ?? '')
  const [name, setName] = useState(plugin?.name ?? '')
  const [version, setVersion] = useState(plugin?.version ?? '0.1.0')
  const [summary, setSummary] = useState(plugin?.summary ?? '')
  const [category, setCategory] = useState(plugin?.category ?? '')
  const [tagsText, setTagsText] = useState(plugin?.tags.join(', ') ?? '')
  const [icon, setIcon] = useState(plugin?.icon ?? '')
  const [license, setLicense] = useState(plugin?.license ?? 'MIT')
  const [manifestText, setManifestText] = useState(JSON.stringify(plugin?.manifest ?? {}, null, 2))
  const [widgetUiText, setWidgetUiText] = useState(JSON.stringify(plugin?.widgetUi ?? {}, null, 2))
  const [sampleText, setSampleText] = useState(JSON.stringify(plugin?.sample ?? {}, null, 2))
  const [revision, setRevision] = useState<number | null>(plugin?.revision ?? null)
  const [changelog, setChangelog] = useState('')
  const [grant, setGrant] = useState(false)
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
  const [discardOpen, setDiscardOpen] = useState(false)
  const [discardText, setDiscardText] = useState('')
  const [reloadError, setReloadError] = useState<IpcError | null>(null)

  const tags = tagsText
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0)
  const documents = {
    manifest: parseDocument('manifest', manifestText),
    widgetUi: parseDocument('widgetUi', widgetUiText),
    sample: parseDocument('sample', sampleText),
  }
  const parsedDraft = studioPluginDraftSchema.safeParse({
    id,
    name,
    version,
    summary,
    category,
    tags,
    icon,
    license,
    manifest: documents.manifest.value ?? {},
    widgetUi: documents.widgetUi.value ?? {},
    sample: documents.sample.value ?? {},
  })
  // One finding per code and message: the schema can report several issues for
  // one field and the verdict list should not repeat them.
  const checks: Check[] = [
    ...new Map(
      [
        ...Object.values(documents).flatMap((document) =>
          document.finding === null ? [] : [document.finding],
        ),
        ...(parsedDraft.success
          ? []
          : parsedDraft.error.issues.map((issue) => {
              const field = String(issue.path[0] ?? 'draft')
              return { code: field, message: plainIssue(field, issue) }
            })),
      ].map((check) => [`${check.code}\u0000${check.message}`, check]),
    ).values(),
  ]
  const checksPass = checks.length === 0
  const idLocked = plugin !== null || revision !== null
  const rowFocusId =
    plugin !== null
      ? `studio-edit-${plugin.id}`
      : revision !== null
        ? `studio-edit-${id}`
        : 'studio-start'

  const touch = (field: string): void => setTouched((current) => new Set([...current, field]))
  const visible = (field: string): boolean => submitted || touched.has(field)
  const fieldError = (field: string): string | null => {
    if (!visible(field)) return null
    const document = documents[field as DocKey]
    if (document?.finding) return document.finding.message
    return checks.find((check) => check.code === field)?.message ?? null
  }
  const idFieldError = idError ?? fieldError('id')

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
    setSubmitted(true)
    setSaveError(null)
    setIdError(null)
    setStale(null)
    setNotice(null)
    if (!checksPass || !parsedDraft.success) return
    setSaveBusy(true)
    try {
      if (revision === null) {
        const result = await window.desk.createStudioPlugin({ draft: parsedDraft.data })
        if (result.ok) {
          setRevision(result.data.plugin.revision)
          setNotice(`Saved as revision ${result.data.plugin.revision}.`)
          props.onSaved()
        } else handleSaveError(result.error)
      } else {
        const result = await window.desk.updateStudioPlugin({
          draft: parsedDraft.data,
          revision,
        })
        if (result.ok) {
          setRevision(result.data.plugin.revision)
          setNotice(`Saved as revision ${result.data.plugin.revision}.`)
          props.onSaved()
        } else handleSaveError(result.error)
      }
    } catch {
      handleSaveError(bridgeFailure)
    } finally {
      setSaveBusy(false)
    }
  }

  const reload = async (): Promise<void> => {
    setReloadError(null)
    try {
      const result = await window.desk.getStudioPlugin({ id })
      if (!result.ok) {
        setReloadError(result.error)
        return
      }
      const fresh = result.data.plugin
      setId(fresh.id)
      setName(fresh.name)
      setVersion(fresh.version)
      setSummary(fresh.summary)
      setCategory(fresh.category)
      setTagsText(fresh.tags.join(', '))
      setIcon(fresh.icon)
      setLicense(fresh.license)
      setManifestText(JSON.stringify(fresh.manifest, null, 2))
      setWidgetUiText(JSON.stringify(fresh.widgetUi, null, 2))
      setSampleText(JSON.stringify(fresh.sample, null, 2))
      setRevision(fresh.revision)
      setStale(null)
      setDiscardOpen(false)
      setDiscardText('')
      setSubmitted(false)
      setTouched(new Set())
    } catch {
      setReloadError(bridgeFailure)
    }
  }

  const publish = async (): Promise<void> => {
    if (!checksPass || revision === null || changelog.trim() === '' || !grant) return
    setPublishBusy(true)
    setPublishError(null)
    setPublishNotice(null)
    setStale(null)
    try {
      const result = await window.desk.publishStudioPlugin({
        id: parsedDraft.success ? parsedDraft.data.id : id,
        revision,
        changelog: changelog.trim(),
        licenseGrant: true,
        validation: { ok: true, failures: [] },
      })
      if (result.ok) {
        setPublishNotice(
          `Submitted as ${result.data.publication.pendingId}. A reviewer decides before it reaches any catalog. This desk keeps its installed copy.`,
        )
        setChangelog('')
        setGrant(false)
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
    checksPass && revision !== null && changelog.trim().length > 0 && grant && !publishBusy

  return (
    <section aria-label="Plugin editor" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="m-0 text-base font-semibold">
          {plugin === null ? 'New plugin' : `Edit ${plugin.name}`}
        </h2>
        <span className={MUTED}>
          {revision === null ? 'Not saved yet' : `Revision ${revision}`}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field
          id="studio-id"
          label="Id"
          error={idFieldError}
          errorCode={idError === null ? undefined : 'STUDIO_DUPLICATE_ID'}
        >
          <input
            id="studio-id"
            value={id}
            disabled={idLocked}
            onChange={(event) => setId(event.target.value)}
            onBlur={() => touch('id')}
            aria-invalid={idFieldError !== null}
            aria-describedby={describedBy('studio-id', idFieldError)}
            className={FIELD}
          />
        </Field>
        <Field id="studio-name" label="Name" error={fieldError('name')}>
          <input
            id="studio-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onBlur={() => touch('name')}
            aria-invalid={fieldError('name') !== null}
            aria-describedby={describedBy('studio-name', fieldError('name'))}
            className={FIELD}
          />
        </Field>
        <Field id="studio-version" label="Version" error={fieldError('version')}>
          <input
            id="studio-version"
            value={version}
            onChange={(event) => setVersion(event.target.value)}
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
            <p id="studio-summary-count" className={MUTED} aria-live="polite">
              {summary.length}/120
            </p>
          }
        >
          <input
            id="studio-summary"
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
            onBlur={() => touch('summary')}
            aria-invalid={fieldError('summary') !== null}
            aria-describedby={describedBy('studio-summary', fieldError('summary'))}
            className={FIELD}
          />
        </Field>
        <Field id="studio-category" label="Category" error={fieldError('category')}>
          <input
            id="studio-category"
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            onBlur={() => touch('category')}
            aria-invalid={fieldError('category') !== null}
            aria-describedby={describedBy('studio-category', fieldError('category'))}
            className={FIELD}
          />
        </Field>
        <Field id="studio-tags" label="Tags (comma separated)" error={fieldError('tags')}>
          <input
            id="studio-tags"
            value={tagsText}
            onChange={(event) => setTagsText(event.target.value)}
            onBlur={() => touch('tags')}
            aria-invalid={fieldError('tags') !== null}
            aria-describedby={describedBy('studio-tags', fieldError('tags'))}
            className={FIELD}
          />
        </Field>
        <Field id="studio-icon" label="Icon" error={fieldError('icon')}>
          <input
            id="studio-icon"
            value={icon}
            onChange={(event) => setIcon(event.target.value)}
            onBlur={() => touch('icon')}
            aria-invalid={fieldError('icon') !== null}
            aria-describedby={describedBy('studio-icon', fieldError('icon'))}
            className={FIELD}
          />
        </Field>
        <Field id="studio-license" label="License" error={fieldError('license')}>
          <input
            id="studio-license"
            value={license}
            onChange={(event) => setLicense(event.target.value)}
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
          value={manifestText}
          spellCheck={false}
          onChange={(event) => setManifestText(event.target.value)}
          onBlur={() => touch('manifest')}
          aria-invalid={fieldError('manifest') !== null}
          aria-describedby={describedBy('studio-manifest', fieldError('manifest'))}
          className={TEXTAREA}
        />
      </Field>
      <Field id="studio-widget-ui" label="Widget UI (JSON)" error={fieldError('widgetUi')}>
        <textarea
          id="studio-widget-ui"
          value={widgetUiText}
          spellCheck={false}
          onChange={(event) => setWidgetUiText(event.target.value)}
          onBlur={() => touch('widgetUi')}
          aria-invalid={fieldError('widgetUi') !== null}
          aria-describedby={describedBy('studio-widget-ui', fieldError('widgetUi'))}
          className={TEXTAREA}
        />
      </Field>
      <Field id="studio-sample" label="Sample (JSON)" error={fieldError('sample')}>
        <textarea
          id="studio-sample"
          value={sampleText}
          spellCheck={false}
          onChange={(event) => setSampleText(event.target.value)}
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
              <li key={`${check.code}-${check.message}`} className="text-sm text-[var(--text-2)]">
                <span className="text-[var(--muted)]">{check.code}</span>: {check.message}
              </li>
            ))}
          </ul>
        )}
      </section>

      {stale === null ? null : (
        <section
          aria-label="Stale revision"
          className={INNER}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || !discardOpen) return
            event.preventDefault()
            setDiscardOpen(false)
            setDiscardText('')
            document.getElementById('studio-discard')?.focus()
          }}
        >
          <p className="m-0 text-sm text-[var(--text-2)]">{stale.message}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              id="studio-discard"
              type="button"
              className={BUTTON}
              onClick={() => setDiscardOpen(true)}
            >
              Discard edits and reload
            </button>
            <button
              type="button"
              className={BUTTON}
              onClick={() => {
                setStale(null)
                setDiscardOpen(false)
                setDiscardText('')
              }}
            >
              Keep editing
            </button>
          </div>
          {discardOpen ? (
            <div className="mt-2 flex flex-col gap-1">
              <label htmlFor="studio-discard-confirm" className={LABEL}>
                Type "discard" to confirm
              </label>
              <input
                id="studio-discard-confirm"
                value={discardText}
                onChange={(event) => setDiscardText(event.target.value)}
                className={FIELD}
              />
              <button
                type="button"
                className={`${BUTTON} self-start`}
                disabled={discardText !== 'discard'}
                onClick={() => void reload()}
              >
                Reload plugin
              </button>
            </div>
          ) : null}
          {reloadError === null ? null : (
            <p role="alert" data-error-code={reloadError.code} className={ERROR}>
              {reloadError.message}
            </p>
          )}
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
          className={TEXTAREA}
          rows={3}
        />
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
        {publishError === null ? null : (
          <p role="alert" data-error-code={publishError.code} className={ERROR}>
            {publishError.message}
          </p>
        )}
        {publishNotice === null ? null : (
          <p role="status" className="m-0 text-sm text-[var(--text-2)]">
            {publishNotice}
          </p>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={BUTTON} disabled={saveBusy} onClick={() => void save()}>
          Save plugin
        </button>
        <button type="button" className={BUTTON} onClick={() => props.onClose(rowFocusId)}>
          Back to plugins
        </button>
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
    </section>
  )
}
