import { type JSX, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import type { IpcError } from '../../shared/ipc-contract'
import { type StudioPlugin, studioPluginIdSchema } from '../../shared/studio'
import { BUTTON } from './control-styles'
import { StudioDiscardConfirm } from './studio-confirm'
import { StudioPublish } from './studio-publish'
import {
  bridgeFailure,
  type DraftFields,
  deleteStudioDraft,
  describedBy,
  describedByAll,
  ERROR,
  FIELD,
  getStudioDraft,
  INNER,
  initialFields,
  LABEL,
  MUTED,
  NEW_DRAFT_KEY,
  pluginDraftKey,
  sameFields,
  setStudioDraft,
  TEXTAREA,
} from './studio-shared'
import {
  CHANGELOG_MAX,
  checkDocument,
  checkFieldIssues,
  type DocKey,
  draftPayload,
  mergeChecks,
  SUMMARY_MAX,
} from './studio-validation'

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
  /** Tells the shell that a write is in flight, so it can hold navigation. */
  readonly onWriteInFlight?: ((active: boolean) => void) | undefined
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
  const dropOpeningDraft =
    draftMatchesRecord && openingDraft.changelog === '' && !openingDraft.grant
  const [restored, setRestored] = useState(openingDraft !== null && !dropOpeningDraft)
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set())
  const [submitted, setSubmitted] = useState(false)
  const [saveBusy, setSaveBusy] = useState(false)
  const [publishBusy, setPublishBusy] = useState(false)
  const [saveError, setSaveError] = useState<IpcError | null>(null)
  const [idError, setIdError] = useState<string | null>(null)
  const [publishError, setPublishError] = useState<IpcError | null>(
    openingDraft?.publishError ?? null,
  )
  const lastPublishFailure = useRef<IpcError | null>(openingDraft?.publishError ?? null)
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
  const moveKey = (next: string): void => {
    if (next !== draftKey) setDraftKey(next)
  }
  const fieldsDirty = !sameFields(fields, baseline.current)
  // The publish inputs are unsaved work too, but they do not gate Publish: they
  // are what Publish sends. Only the plugin fields have a saved counterpart.
  const formDirty =
    fieldsDirty || changelog !== baselineChangelog.current || grant !== baselineGrant.current

  // The session store is always current, not written on unmount: the
  // App-level unload guard reads it while this editor is still mounted, and a
  // rail switch only unmounts. A clean editor removes its entry.
  useEffect(() => {
    if (!formDirty) {
      deleteStudioDraft(draftKey)
      return
    }
    setStudioDraft(draftKey, {
      fields,
      revision,
      changelog,
      grant,
      publishError: lastPublishFailure.current,
    })
  }, [draftKey, formDirty, fields, revision, changelog, grant])
  useEffect(() => {
    if (stale !== null) staleMessage.current?.focus()
  }, [stale])
  useEffect(() => {
    if (stale === null) setReloadError(null)
  }, [stale])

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
  const { id, name, version, summary, category, tagsText, icon, license } = fields
  const fieldChecks = useMemo(
    () => checkFieldIssues({ id, name, version, summary, category, tagsText, icon, license }),
    [id, name, version, summary, category, tagsText, icon, license],
  )
  // One finding per code and message: the schema can report several issues for
  // one field and the verdict list should not repeat them.
  const checks = mergeChecks(documents, fieldChecks)
  const checksPass = checks.length === 0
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
    const payload = draftPayload(fields, documents)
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
      const nextKey = pluginDraftKey(saved.id)
      // Module functions, not an effect: this callback can outlive the
      // component, and a stale NEW entry must not survive the save.
      deleteStudioDraft(draftKey)
      if (changelog !== baselineChangelog.current || grant !== baselineGrant.current) {
        setStudioDraft(nextKey, {
          fields: initialFields(saved),
          revision: saved.revision,
          changelog,
          grant,
          publishError: lastPublishFailure.current,
        })
      }
      moveKey(nextKey)
      setFields(initialFields(saved))
      baseline.current = initialFields(saved)
      savedRevision.current = saved.revision
      setRevision(saved.revision)
      setStale(null)
      setNotice(`Saved as revision ${saved.revision}.`)
      setRestored(false)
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
      moveKey(pluginDraftKey(fresh.id))
      setFields(initialFields(fresh))
      baseline.current = initialFields(fresh)
      savedRevision.current = fresh.revision
      setRevision(fresh.revision)
      setStale(null)
      setConfirm(null)
      setSubmitted(false)
      setTouched(new Set())
      setIdError(null)
      setSaveError(null)
      setNotice(null)
      setRestored(false)
      lastPublishFailure.current = null
      setPublishError(null)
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
    setIdError(null)
    setSaveError(null)
    setNotice(null)
    lastPublishFailure.current = null
    setPublishError(null)
    setRestored(false)
    document.getElementById('studio-name')?.focus()
  }

  /** Close the typed confirm and put focus back on the button that opened it. */
  const closeConfirm = (): void => {
    const opener = confirm?.kind === 'stale' ? 'studio-discard' : 'studio-discard-draft'
    setConfirm(null)
    document.getElementById(opener)?.focus()
  }

  /**
   * Record a publish failure in the session store as well as on screen: the
   * editor may unmount before the next render, and the failure is still the
   * user's to see. Module functions, so this works without a mounted component.
   */
  const rememberPublishFailure = (error: IpcError): void => {
    lastPublishFailure.current = error
    if (!formDirty) return
    setStudioDraft(draftKey, {
      fields,
      revision,
      changelog,
      grant,
      publishError: error,
    })
  }

  const publish = async (): Promise<void> => {
    if (saveBusy || publishBusy) return
    const payload = draftPayload(fields, documents)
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
        lastPublishFailure.current = null
        setPublishError(null)
        setRestored(false)
        props.onPublished()
      } else if (result.error.code === 'STUDIO_REVISION_CONFLICT') {
        rememberPublishFailure(result.error)
        setStale({ message: result.error.message })
      } else {
        rememberPublishFailure(result.error)
        setPublishError(result.error)
      }
    } catch {
      rememberPublishFailure(bridgeFailure)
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
  useEffect(() => {
    const change = props.onWriteInFlight
    change?.(inFlight)
    return () => change?.(false)
  }, [inFlight, props.onWriteInFlight])

  return (
    <section aria-label="Plugin editor" className="flex min-w-0 flex-col gap-4">
      <fieldset
        aria-label="Plugin fields"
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
          <StudioDiscardConfirm
            kind={confirm.kind}
            text={confirm.text}
            onChange={(text) => setConfirm({ kind: confirm.kind, text })}
            onConfirm={() => (confirm.kind === 'stale' ? void reload() : discardDraft())}
            onCancel={closeConfirm}
          />
        )}

        <StudioPublish
          canPublish={canPublish}
          fieldsDirty={fieldsDirty}
          changelog={changelog}
          changelogLength={changelogLength}
          changelogError={changelogError}
          grant={grant}
          publishError={publishError}
          publishNotice={publishNotice}
          onChangelogChange={setChangelog}
          onGrantChange={setGrant}
          onPublish={() => void publish()}
        />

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
    </section>
  )
}
