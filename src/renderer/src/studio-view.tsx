import { type JSX, type KeyboardEvent, useCallback, useEffect, useId, useState } from 'react'
import type { IpcError } from '../../shared/ipc-contract'
import type { PluginRunResult } from '../../shared/plugins'
import type { StudioPlugin, StudioPublication, StudioPublicationStatus } from '../../shared/studio'
import { BUTTON } from './control-styles'
import { useFaceWait } from './face/useFaceWait'
import { elementText } from './plugin-card-text'
import { StudioEditor } from './studio-form'

/**
 * The Studio screen: what is authored on this desk and what is waiting for a
 * review decision. It owns two reads (the plugin list and the publication
 * queue), the inline delete and run results, and the switch into the editor.
 */

type RunState = PluginRunResult | { readonly error: IpcError }

const bridgeFailure: IpcError = {
  code: 'INTERNAL',
  message: 'The main process did not respond.',
}

const CARD = 'rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-5 py-4'
const INNER = 'rounded-[var(--r-card)] border border-[var(--rule)] bg-[var(--surface)] px-4 py-3'
const MUTED = 'm-0 text-xs text-[var(--muted)]'
const BODY = 'm-0 text-sm text-[var(--text-2)]'
const ERROR = 'm-0 text-sm text-[var(--bad)]'
const TEXTAREA =
  'rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]'

const STATUS_LABEL: Readonly<Record<StudioPublicationStatus, string>> = {
  'pending-review': 'Pending review',
  approved: 'Approved',
  rejected: 'Rejected',
}

const time = (value: number): { readonly label: string; readonly iso: string | undefined } => {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return { label: 'unknown time', iso: undefined }
  return { label: date.toLocaleString(), iso: date.toISOString() }
}

const checksLine = (publication: StudioPublication): string =>
  publication.validation.ok
    ? 'Checks passed.'
    : `Checks: ${publication.validation.failures
        .map((failure) => `${failure.code}: ${failure.message}`)
        .join('; ')}`

export function StudioView(): JSX.Element {
  const [plugins, setPlugins] = useState<StudioPlugin[] | null>(null)
  const [pluginError, setPluginError] = useState<IpcError | null>(null)
  const [publications, setPublications] = useState<StudioPublication[] | null>(null)
  const [queueError, setQueueError] = useState<IpcError | null>(null)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<{ readonly plugin: StudioPlugin | null } | null>(null)
  const [returnFocus, setReturnFocus] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [deleteBusy, setDeleteBusy] = useState<string | null>(null)
  const [deleteErrors, setDeleteErrors] = useState<Readonly<Record<string, IpcError>>>({})
  const [runStates, setRunStates] = useState<Readonly<Record<string, RunState>>>({})
  const [runBusy, setRunBusy] = useState<string | null>(null)
  const [refusing, setRefusing] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState<string | null>(null)
  const [decideBusy, setDecideBusy] = useState<string | null>(null)
  const [decideErrors, setDecideErrors] = useState<Readonly<Record<string, IpcError>>>({})
  const [queueNotice, setQueueNotice] = useState<string | null>(null)

  useFaceWait(useId(), {
    active: busy,
    label: 'Working on Studio',
    quiet: pluginError !== null || queueError !== null,
    mood: 'working',
  })

  const loadPlugins = useCallback(async (): Promise<void> => {
    setPluginError(null)
    try {
      const result = await window.desk.listStudioPlugins()
      if (result.ok) setPlugins(result.data.plugins)
      else {
        setPlugins(null)
        setPluginError(result.error)
      }
    } catch {
      setPlugins(null)
      setPluginError(bridgeFailure)
    }
  }, [])

  const loadQueue = useCallback(async (): Promise<void> => {
    setQueueError(null)
    try {
      const result = await window.desk.listStudioPublications()
      if (result.ok) setPublications(result.data.publications)
      else {
        setPublications(null)
        setQueueError(result.error)
      }
    } catch {
      setPublications(null)
      setQueueError(bridgeFailure)
    }
  }, [])

  const loadAll = useCallback(async (): Promise<void> => {
    setBusy(true)
    await Promise.all([loadPlugins(), loadQueue()])
    setBusy(false)
  }, [loadPlugins, loadQueue])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  useEffect(() => {
    if (editing !== null || returnFocus === null) return
    document.getElementById(returnFocus)?.focus()
    setReturnFocus(null)
  }, [editing, returnFocus])

  const openEditor = (plugin: StudioPlugin | null, focusId: string): void => {
    setReturnFocus(focusId)
    setEditing({ plugin })
  }

  const closeEditor = (focusId: string): void => {
    setReturnFocus(focusId)
    setEditing(null)
  }

  const remove = async (plugin: StudioPlugin): Promise<void> => {
    setDeleteBusy(plugin.id)
    setDeleteErrors((current) => {
      const next = { ...current }
      delete next[plugin.id]
      return next
    })
    try {
      const result = await window.desk.deleteStudioPlugin({
        id: plugin.id,
        revision: plugin.revision,
      })
      if (result.ok) {
        setPlugins((current) => current?.filter((row) => row.id !== plugin.id) ?? current)
        setConfirmDelete(null)
      } else {
        setDeleteErrors((current) => ({ ...current, [plugin.id]: result.error }))
      }
    } catch {
      setDeleteErrors((current) => ({ ...current, [plugin.id]: bridgeFailure }))
    } finally {
      setDeleteBusy(null)
    }
  }

  const run = async (plugin: StudioPlugin): Promise<void> => {
    setRunBusy(plugin.id)
    setRunStates((current) => {
      const next = { ...current }
      delete next[plugin.id]
      return next
    })
    try {
      const result = await window.desk.runPlugin({ pluginId: plugin.id })
      setRunStates((current) => ({
        ...current,
        [plugin.id]: result.ok ? result.data : { error: result.error },
      }))
    } catch {
      setRunStates((current) => ({ ...current, [plugin.id]: { error: bridgeFailure } }))
    } finally {
      setRunBusy(null)
    }
  }

  const decide = async (
    publication: StudioPublication,
    decision: 'approve' | 'refuse',
  ): Promise<void> => {
    const trimmed = reason.trim()
    if (decision === 'refuse' && trimmed === '') {
      setReasonError('Say why this publication is refused.')
      return
    }
    setDecideBusy(publication.pendingId)
    setDecideErrors((current) => {
      const next = { ...current }
      delete next[publication.pendingId]
      return next
    })
    setQueueNotice(null)
    try {
      const result = await window.desk.decideStudioPublication({
        pendingId: publication.pendingId,
        revision: publication.revision,
        decision:
          decision === 'approve'
            ? { decision: 'approve' }
            : { decision: 'reject', reason: trimmed },
      })
      if (result.ok) {
        const updated = result.data.publication
        setPublications(
          (current) =>
            current?.map((row) => (row.pendingId === updated.pendingId ? updated : row)) ?? current,
        )
        setQueueNotice(decision === 'approve' ? 'Publication approved.' : 'Publication refused.')
        setRefusing(null)
        setReason('')
        setReasonError(null)
      } else if (result.error.code === 'STUDIO_REVISION_CONFLICT') {
        setDecideErrors((current) => ({
          ...current,
          [publication.pendingId]: {
            code: 'STUDIO_REVISION_CONFLICT',
            message: 'This publication was decided elsewhere.',
          },
        }))
      } else {
        setDecideErrors((current) => ({
          ...current,
          [publication.pendingId]: result.error,
        }))
      }
    } catch {
      setDecideErrors((current) => ({
        ...current,
        [publication.pendingId]: bridgeFailure,
      }))
    } finally {
      setDecideBusy(null)
    }
  }

  const rowKeyDown = (event: KeyboardEvent<HTMLLIElement>, plugin: StudioPlugin): void => {
    if (event.key !== 'Escape') return
    if (confirmDelete === plugin.id) {
      event.preventDefault()
      setConfirmDelete(null)
      document.getElementById(`studio-delete-${plugin.id}`)?.focus()
      return
    }
    if (runStates[plugin.id] !== undefined) {
      event.preventDefault()
      setRunStates((current) => {
        const next = { ...current }
        delete next[plugin.id]
        return next
      })
      document.getElementById(`studio-run-${plugin.id}`)?.focus()
    }
  }

  const renderRun = (plugin: StudioPlugin): JSX.Element | null => {
    const output = runStates[plugin.id]
    if (output === undefined) return null
    if ('error' in output) {
      if (output.error.code === 'PLUGIN_NOT_INSTALLED') {
        return (
          <p role="alert" data-error-code="PLUGIN_NOT_INSTALLED" className={MUTED}>
            This artifact is not installed on the desk yet. Install it from the marketplace list on
            the Desk tab.
          </p>
        )
      }
      return (
        <p role="alert" data-error-code={output.error.code} className={ERROR}>
          {output.error.message}
        </p>
      )
    }
    return (
      <div
        data-plugin-output={plugin.id}
        data-plugin-state={output.state}
        className="flex flex-col gap-1"
      >
        {output.elements.map((element) => (
          <p key={JSON.stringify(element)} data-element-kind={element.kind} className={BODY}>
            {elementText(element)}
          </p>
        ))}
      </div>
    )
  }

  return (
    <div className="flex max-w-[720px] flex-col gap-8">
      {editing === null ? (
        <>
          <section aria-label="Your plugins" className="flex flex-col gap-3">
            <h2 className="m-0 text-base font-semibold">Your plugins</h2>
            {pluginError === null ? (
              plugins === null ? (
                <p role="status" className={MUTED}>
                  Loading your plugins…
                </p>
              ) : plugins.length === 0 ? (
                <div className={`${CARD} flex flex-col items-start gap-3`}>
                  <p className={BODY}>
                    Nothing is authored here yet. Plugins you write in Studio will be listed on this
                    screen.
                  </p>
                  <button
                    id="studio-start"
                    type="button"
                    className={BUTTON}
                    onClick={() => openEditor(null, 'studio-start')}
                  >
                    Start a plugin
                  </button>
                </div>
              ) : (
                <ul aria-label="Authored plugins" className="m-0 flex list-none flex-col gap-3 p-0">
                  {plugins.map((plugin) => {
                    const updated = time(plugin.updatedAt)
                    return (
                      <li
                        key={plugin.id}
                        data-plugin-id={plugin.id}
                        className={`${CARD} flex flex-col gap-2`}
                        onKeyDown={(event) => rowKeyDown(event, plugin)}
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <strong>{plugin.name}</strong>
                          <span className={MUTED}>
                            version {plugin.version} · revision {plugin.revision}
                          </span>
                        </div>
                        <p className={MUTED}>
                          {plugin.id} · updated{' '}
                          <time dateTime={updated.iso} title={updated.iso}>
                            {updated.label}
                          </time>
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            id={`studio-edit-${plugin.id}`}
                            type="button"
                            className={BUTTON}
                            onClick={() => openEditor(plugin, `studio-edit-${plugin.id}`)}
                          >
                            Edit
                          </button>
                          <button
                            id={`studio-delete-${plugin.id}`}
                            type="button"
                            className={BUTTON}
                            onClick={() => setConfirmDelete(plugin.id)}
                          >
                            Delete
                          </button>
                          <button
                            id={`studio-run-${plugin.id}`}
                            type="button"
                            className={BUTTON}
                            disabled={runBusy === plugin.id}
                            onClick={() => void run(plugin)}
                          >
                            Run in desk
                          </button>
                        </div>
                        {confirmDelete === plugin.id ? (
                          <div className={`${INNER} flex flex-col gap-2`}>
                            <p className={BODY}>
                              Delete '{plugin.id}'? This removes the authored copy from this desk.
                              Copies already installed keep running.
                            </p>
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                className={BUTTON}
                                disabled={deleteBusy === plugin.id}
                                onClick={() => void remove(plugin)}
                              >
                                Delete plugin
                              </button>
                              <button
                                type="button"
                                className={BUTTON}
                                onClick={() => {
                                  setConfirmDelete(null)
                                  document.getElementById(`studio-delete-${plugin.id}`)?.focus()
                                }}
                              >
                                Keep plugin
                              </button>
                            </div>
                          </div>
                        ) : null}
                        {deleteErrors[plugin.id] === undefined ? null : (
                          <p
                            role="alert"
                            data-error-code={deleteErrors[plugin.id]?.code}
                            className={ERROR}
                          >
                            {deleteErrors[plugin.id]?.message}
                          </p>
                        )}
                        {renderRun(plugin)}
                      </li>
                    )
                  })}
                </ul>
              )
            ) : (
              <>
                <p role="alert" data-error-code={pluginError.code} className={ERROR}>
                  {pluginError.message}
                </p>
                <button
                  type="button"
                  className={`${BUTTON} self-start`}
                  onClick={() => void loadAll()}
                >
                  Retry
                </button>
              </>
            )}
          </section>

          <section aria-label="Publication queue" className="flex flex-col gap-3">
            <h2 className="m-0 text-base font-semibold">Publication queue</h2>
            {queueNotice === null ? null : (
              <p role="status" className={MUTED}>
                {queueNotice}
              </p>
            )}
            {queueError === null ? (
              publications === null ? (
                <p role="status" className={MUTED}>
                  Reading the queue…
                </p>
              ) : publications.length === 0 ? (
                <p className={BODY}>
                  Nothing is waiting for review. Submit a plugin from the editor.
                </p>
              ) : (
                <ul
                  aria-label="Queued publications"
                  className="m-0 flex list-none flex-col gap-3 p-0"
                >
                  {publications.map((publication) => (
                    <li
                      key={publication.pendingId}
                      data-pending-id={publication.pendingId}
                      data-status={publication.status}
                      className={`${CARD} flex flex-col gap-2`}
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <strong>{publication.submission.name}</strong>
                        <span data-status={publication.status} className={MUTED}>
                          {STATUS_LABEL[publication.status]}
                        </span>
                      </div>
                      <p className={MUTED}>
                        {publication.submission.id} · version {publication.submission.version} ·
                        revision {publication.submission.revision}
                      </p>
                      <p className={BODY}>{publication.changelog}</p>
                      <p className={MUTED}>{checksLine(publication)}</p>
                      {publication.decisionReason === null ? null : (
                        <p className={BODY}>Decision reason: {publication.decisionReason}</p>
                      )}
                      {publication.status !== 'pending-review' ? null : (
                        <>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              className={BUTTON}
                              disabled={decideBusy === publication.pendingId}
                              onClick={() => void decide(publication, 'approve')}
                            >
                              Approve publication
                            </button>
                            <button
                              id={`studio-refuse-${publication.pendingId}`}
                              type="button"
                              className={BUTTON}
                              aria-expanded={refusing === publication.pendingId}
                              onClick={() => {
                                if (refusing === publication.pendingId) {
                                  setRefusing(null)
                                  setReason('')
                                  setReasonError(null)
                                  return
                                }
                                setRefusing(publication.pendingId)
                                setReason('')
                                setReasonError(null)
                              }}
                            >
                              Refuse publication
                            </button>
                          </div>
                          {refusing === publication.pendingId ? (
                            <fieldset
                              aria-label="Refuse publication"
                              className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
                              onKeyDown={(event) => {
                                if (event.key !== 'Escape') return
                                event.preventDefault()
                                setRefusing(null)
                                setReason('')
                                setReasonError(null)
                                document
                                  .getElementById(`studio-refuse-${publication.pendingId}`)
                                  ?.focus()
                              }}
                            >
                              <label
                                htmlFor={`studio-reason-${publication.pendingId}`}
                                className="text-sm font-medium"
                              >
                                Reason for refusing
                              </label>
                              <textarea
                                id={`studio-reason-${publication.pendingId}`}
                                value={reason}
                                onChange={(event) => setReason(event.target.value)}
                                aria-invalid={reasonError !== null}
                                aria-describedby={
                                  reasonError === null
                                    ? undefined
                                    : `studio-reason-error-${publication.pendingId}`
                                }
                                className={TEXTAREA}
                                rows={3}
                              />
                              {reasonError === null ? null : (
                                <p
                                  id={`studio-reason-error-${publication.pendingId}`}
                                  role="alert"
                                  className={ERROR}
                                >
                                  {reasonError}
                                </p>
                              )}
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  className={BUTTON}
                                  disabled={decideBusy === publication.pendingId}
                                  onClick={() => void decide(publication, 'refuse')}
                                >
                                  Send refusal
                                </button>
                                <button
                                  type="button"
                                  className={BUTTON}
                                  onClick={() => {
                                    setRefusing(null)
                                    setReason('')
                                    setReasonError(null)
                                    document
                                      .getElementById(`studio-refuse-${publication.pendingId}`)
                                      ?.focus()
                                  }}
                                >
                                  Keep review
                                </button>
                              </div>
                            </fieldset>
                          ) : null}
                        </>
                      )}
                      {decideErrors[publication.pendingId] === undefined ? null : (
                        <div className="flex flex-col gap-2">
                          <p
                            role="alert"
                            data-error-code={decideErrors[publication.pendingId]?.code}
                            className={ERROR}
                          >
                            {decideErrors[publication.pendingId]?.message}
                          </p>
                          {decideErrors[publication.pendingId]?.code ===
                          'STUDIO_REVISION_CONFLICT' ? (
                            <button
                              type="button"
                              className={`${BUTTON} self-start`}
                              onClick={() => {
                                setDecideErrors({})
                                setRefusing(null)
                                setQueueNotice(null)
                                void loadQueue()
                              }}
                            >
                              Refresh
                            </button>
                          ) : null}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )
            ) : (
              <>
                <p role="alert" data-error-code={queueError.code} className={ERROR}>
                  {queueError.message}
                </p>
                <button
                  type="button"
                  className={`${BUTTON} self-start`}
                  onClick={() => void loadAll()}
                >
                  Retry
                </button>
              </>
            )}
          </section>
        </>
      ) : (
        <StudioEditor
          plugin={editing.plugin}
          onClose={closeEditor}
          onSaved={() => void loadPlugins()}
          onPublished={() => void loadQueue()}
        />
      )}
    </div>
  )
}
