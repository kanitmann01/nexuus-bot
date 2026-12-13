import { type JSX, type KeyboardEvent, useCallback, useEffect, useId, useState } from 'react'
import type { IpcError } from '../../shared/ipc-contract'
import type { StudioPlugin, StudioPublication, StudioPublicationStatus } from '../../shared/studio'
import { BUTTON } from './control-styles'
import { useFaceWait } from './face/useFaceWait'
import { StudioEditor } from './studio-form'
import { type RunState, StudioRunResult } from './studio-run'
import {
  BODY,
  bridgeFailure,
  CARD,
  deleteRefusalReason,
  deleteStudioDraft,
  ERROR_LINE,
  FIELD,
  getRefusalReason,
  hasStudioDraft,
  INNER,
  MUTED,
  NEW_DRAFT_KEY,
  pluginDraftKey,
  pruneRefusalReasons,
  setRefusalReason,
} from './studio-shared'

/**
 * The Studio screen: what is authored on this desk and what is waiting for a
 * review decision. It owns two reads (the plugin list and the publication
 * queue), the inline delete and run results, and the switch into the editor.
 */

// Mirrors the refusal reason bound in the Studio contract.
const REASON_MAX = 2000

const STATUS_LABEL: Readonly<Record<StudioPublicationStatus, string>> = {
  'pending-review': 'Pending review',
  approved: 'Approved',
  rejected: 'Rejected',
}

const focus = (id: string): void => document.getElementById(id)?.focus()

// In-flight Studio writes are counted per key, not held as one busy id: a second
// delete or decision must not clear the lock the first one is still holding.
type BusyCounts = Readonly<Record<string, number>>

const adjustBusy = (counts: BusyCounts, key: string, delta: number): BusyCounts => {
  const nextCount = (counts[key] ?? 0) + delta
  const next = { ...counts }
  if (nextCount <= 0) {
    delete next[key]
  } else {
    next[key] = nextCount
  }
  return next
}

const time = (value: number): { readonly label: string; readonly iso: string | undefined } => {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return { label: 'unknown time', iso: undefined }
  return { label: date.toLocaleString(), iso: date.toISOString() }
}

/** The stored verdict as one line: failures whenever present, then the bare verdict. */
const checksLine = (publication: StudioPublication): string => {
  const { failures, ok } = publication.validation
  if (failures.length > 0) {
    return `Checks: ${failures.map((failure) => `${failure.code}: ${failure.message}`).join('; ')}`
  }
  return ok ? 'Checks passed.' : 'Checks did not pass.'
}

export function StudioView(props: {
  readonly onWriteInFlightChange?: ((active: boolean) => void) | undefined
}): JSX.Element {
  const [plugins, setPlugins] = useState<StudioPlugin[] | null>(null)
  const [pluginError, setPluginError] = useState<IpcError | null>(null)
  const [publications, setPublications] = useState<StudioPublication[] | null>(null)
  const [queueError, setQueueError] = useState<IpcError | null>(null)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<{
    readonly plugin: StudioPlugin | null
    readonly originId: string
  } | null>(null)
  const [returnFocus, setReturnFocus] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [deleteBusyCounts, setDeleteBusyCounts] = useState<BusyCounts>({})
  const [deleteErrors, setDeleteErrors] = useState<Readonly<Record<string, IpcError>>>({})
  const [listNotice, setListNotice] = useState<string | null>(null)
  const [runStates, setRunStates] = useState<Readonly<Record<string, RunState>>>({})
  const [runBusy, setRunBusy] = useState<string | null>(null)
  const [refusing, setRefusing] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState<string | null>(null)
  const [decideBusyCounts, setDecideBusyCounts] = useState<BusyCounts>({})
  const [decideErrors, setDecideErrors] = useState<Readonly<Record<string, IpcError>>>({})
  const [queueNotice, setQueueNotice] = useState<string | null>(null)
  const [editorWrite, setEditorWrite] = useState(false)

  // The shell holds navigation while a Studio write is in flight: the rail
  // lives outside the editor's disabled fieldset.
  const deleteBusyIds = Object.keys(deleteBusyCounts)
  const decideBusyIds = Object.keys(decideBusyCounts)
  const writeInFlight = editorWrite || decideBusyIds.length > 0 || deleteBusyIds.length > 0
  useEffect(() => {
    const change = props.onWriteInFlightChange
    change?.(writeInFlight)
    return () => change?.(false)
  }, [writeInFlight, props.onWriteInFlightChange])

  useFaceWait(useId(), {
    active: busy,
    label: 'Working on Studio',
    quiet: pluginError !== null || queueError !== null,
    mood: 'working',
  })

  const loadPlugins = useCallback(async (): Promise<StudioPlugin[] | null> => {
    setPluginError(null)
    setDeleteErrors({})
    // A refresh is a fresh view: results and notices describe rows as they were.
    setRunStates({})
    setListNotice(null)
    setConfirmDelete(null)
    try {
      const result = await window.desk.listStudioPlugins()
      if (result.ok) {
        setPlugins(result.data.plugins)
        return result.data.plugins
      }
      setPlugins(null)
      setPluginError(result.error)
    } catch {
      setPlugins(null)
      setPluginError(bridgeFailure)
    }
    return null
  }, [])

  const loadQueue = useCallback(async (): Promise<void> => {
    setQueueError(null)
    setDecideErrors({})
    setQueueNotice(null)
    try {
      const result = await window.desk.listStudioPublications()
      if (result.ok) {
        setPublications(result.data.publications)
        // A reason belongs to a publication that is still waiting.
        pruneRefusalReasons(
          new Set(
            result.data.publications
              .filter((publication) => publication.status === 'pending-review')
              .map((publication) => publication.pendingId),
          ),
        )
      } else {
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

  // An explicit refresh moves focus to the section it refreshed.
  const refreshPlugins = useCallback(async (): Promise<void> => {
    await loadPlugins()
    focus('studio-plugins-heading')
  }, [loadPlugins])
  const refreshQueue = useCallback(async (): Promise<void> => {
    await loadQueue()
    focus('studio-queue-heading')
  }, [loadQueue])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  // Retry when the refreshed list lands: closing the editor kicks off a reload,
  // so the row control may not exist yet on the first pass after Back.
  // biome-ignore lint/correctness/useExhaustiveDependencies: plugins and writeInFlight only retrigger the focus retry.
  useEffect(() => {
    if (editing !== null || returnFocus === null) return
    const target = document.getElementById(returnFocus)
    if (target === null) return
    target.focus()
    // A disabled control silently refuses focus: keep the intent pending and
    // retry when the list or the write lock changes.
    if (document.activeElement === target) setReturnFocus(null)
  }, [editing, returnFocus, plugins, writeInFlight])

  const openEditor = (plugin: StudioPlugin | null, focusId: string): void => {
    setReturnFocus(focusId)
    setEditing({ plugin, originId: focusId })
  }

  const closeEditor = (focusId: string): void => {
    setReturnFocus(focusId)
    setEditing(null)
    // A saved or reloaded record may have a new revision; the list is the truth.
    void loadPlugins()
  }

  const remove = async (plugin: StudioPlugin): Promise<void> => {
    setDeleteBusyCounts((current) => adjustBusy(current, plugin.id, 1))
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
        deleteStudioDraft(pluginDraftKey(plugin.id))
        setConfirmDelete(null)
        setListNotice(`Deleted '${plugin.id}'.`)
        focus('studio-plugins-heading')
      } else if (result.error.code === 'STUDIO_NOT_FOUND') {
        // Already gone: the row's absence is the outcome the person wanted.
        setPlugins((current) => current?.filter((row) => row.id !== plugin.id) ?? current)
        deleteStudioDraft(pluginDraftKey(plugin.id))
        setConfirmDelete(null)
        setListNotice(`'${plugin.id}' was already removed.`)
        focus('studio-plugins-heading')
      } else if (result.error.code === 'STUDIO_REVISION_CONFLICT') {
        // The row moved; reload it so the next attempt carries the new revision.
        setConfirmDelete(null)
        const reloaded = await loadPlugins()
        // If the reload shows the row is gone, its draft has no row to return to.
        if (reloaded !== null && !reloaded.some((row) => row.id === plugin.id)) {
          deleteStudioDraft(pluginDraftKey(plugin.id))
        }
        setDeleteErrors((current) => ({ ...current, [plugin.id]: result.error }))
        // The opener is disabled until this write settles: queue the focus
        // intent so it lands once the lock clears (see the effect above).
        setReturnFocus(`studio-delete-${plugin.id}`)
      } else {
        setDeleteErrors((current) => ({ ...current, [plugin.id]: result.error }))
      }
    } catch {
      setDeleteErrors((current) => ({ ...current, [plugin.id]: bridgeFailure }))
    } finally {
      setDeleteBusyCounts((current) => adjustBusy(current, plugin.id, -1))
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

  const reasonLength = reason.trim().length
  const reasonMessage =
    reasonError ??
    (reasonLength > REASON_MAX ? `Keep the reason to ${REASON_MAX} characters.` : null)
  const newDraft = hasStudioDraft(NEW_DRAFT_KEY)

  const decide = async (
    publication: StudioPublication,
    decision: 'approve' | 'refuse',
  ): Promise<void> => {
    const trimmed = reason.trim()
    if (decision === 'refuse' && trimmed === '') {
      setReasonError('Say why this publication is refused.')
      return
    }
    if (decision === 'refuse' && trimmed.length > REASON_MAX) {
      setReasonError(`Keep the reason to ${REASON_MAX} characters.`)
      return
    }
    setDecideBusyCounts((current) => adjustBusy(current, publication.pendingId, 1))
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
        deleteRefusalReason(publication.pendingId)
        setReason('')
        setReasonError(null)
        focus('studio-queue-heading')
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
      setDecideBusyCounts((current) => adjustBusy(current, publication.pendingId, -1))
    }
  }

  const rowKeyDown = (event: KeyboardEvent<HTMLLIElement>, plugin: StudioPlugin): void => {
    if (event.key !== 'Escape') return
    if (confirmDelete === plugin.id) {
      // Escape cannot cancel a write that is already on its way to main.
      if (writeInFlight) return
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

  return (
    <div className="flex max-w-[720px] flex-col gap-8">
      {editing === null ? (
        <>
          <section aria-label="Your plugins" className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="studio-plugins-heading" tabIndex={-1} className="m-0 text-base font-semibold">
                Your plugins
              </h2>
              {plugins !== null && plugins.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    id="studio-new"
                    type="button"
                    className={BUTTON}
                    onClick={() => openEditor(null, 'studio-new')}
                  >
                    New plugin
                  </button>
                  {newDraft ? <span className={MUTED}>Unsaved draft</span> : null}
                  <button type="button" className={BUTTON} onClick={() => void refreshPlugins()}>
                    Refresh plugins
                  </button>
                </div>
              ) : null}
            </div>
            {listNotice === null ? null : (
              <p role="status" className={MUTED}>
                {listNotice}
              </p>
            )}
            {deleteBusyIds.length === 0 ? null : (
              <p role="status" className={MUTED}>
                Deleting {deleteBusyIds.map((id) => `'${id}'`).join(', ')}…
              </p>
            )}
            {pluginError === null ? (
              plugins === null ? (
                <p role="status" className={MUTED}>
                  Loading your plugins…
                </p>
              ) : plugins.length === 0 ? (
                <div className={`${CARD} flex flex-col items-start gap-3`}>
                  <p className={BODY}>
                    {newDraft
                      ? 'Nothing is saved here yet. Your unsaved draft is waiting in the editor.'
                      : 'Nothing is authored here yet. Plugins you write in Studio will be listed on this screen.'}
                  </p>
                  <button
                    id="studio-start"
                    type="button"
                    className={BUTTON}
                    onClick={() => openEditor(null, 'studio-start')}
                  >
                    {newDraft ? 'Continue draft' : 'Start a plugin'}
                  </button>
                </div>
              ) : (
                <ul aria-label="Authored plugins" className="m-0 flex list-none flex-col gap-3 p-0">
                  {plugins.map((plugin) => {
                    const updated = time(plugin.updatedAt)
                    const confirming = confirmDelete === plugin.id
                    return (
                      <li
                        key={plugin.id}
                        data-plugin-id={plugin.id}
                        className={`${CARD} flex min-w-0 flex-col gap-2`}
                        onKeyDown={(event) => rowKeyDown(event, plugin)}
                      >
                        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
                          <strong className="min-w-0 break-words">{plugin.name}</strong>
                          <span className={MUTED}>
                            version {plugin.version} · revision {plugin.revision}
                          </span>
                        </div>
                        <p className={MUTED}>
                          {plugin.id} · updated{' '}
                          <time dateTime={updated.iso} title={updated.iso}>
                            {updated.label}
                          </time>
                          {hasStudioDraft(pluginDraftKey(plugin.id)) ? (
                            <span className="text-[var(--accent-text)]"> · Unsaved edits</span>
                          ) : null}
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
                            disabled={writeInFlight}
                            aria-expanded={confirming}
                            aria-controls={
                              confirming ? `studio-delete-confirm-${plugin.id}` : undefined
                            }
                            onClick={() => setConfirmDelete(confirming ? null : plugin.id)}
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
                        {confirming ? (
                          <fieldset
                            id={`studio-delete-confirm-${plugin.id}`}
                            aria-label={`Delete ${plugin.name}`}
                            disabled={writeInFlight}
                            className={`${INNER} m-0 flex min-w-0 flex-col gap-2`}
                          >
                            <p className={BODY}>
                              Delete '{plugin.id}'? This removes the authored copy from this desk.
                              {hasStudioDraft(pluginDraftKey(plugin.id))
                                ? ' Its unsaved draft is discarded too.'
                                : ''}{' '}
                              Copies already installed keep running.
                            </p>
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                className={BUTTON}
                                disabled={writeInFlight}
                                onClick={() => void remove(plugin)}
                              >
                                Delete plugin
                              </button>
                              <button
                                type="button"
                                className={BUTTON}
                                disabled={writeInFlight}
                                onClick={() => {
                                  setConfirmDelete(null)
                                  document.getElementById(`studio-delete-${plugin.id}`)?.focus()
                                }}
                              >
                                Keep plugin
                              </button>
                            </div>
                          </fieldset>
                        ) : null}
                        {deleteErrors[plugin.id] === undefined ? null : (
                          <p
                            role="alert"
                            data-error-code={deleteErrors[plugin.id]?.code}
                            className={ERROR_LINE}
                          >
                            {deleteErrors[plugin.id]?.message}
                          </p>
                        )}
                        {runStates[plugin.id] === undefined ? null : (
                          <StudioRunResult
                            pluginId={plugin.id}
                            authoredVersion={plugin.version}
                            output={runStates[plugin.id] as RunState}
                          />
                        )}
                      </li>
                    )
                  })}
                </ul>
              )
            ) : (
              <>
                <p role="alert" data-error-code={pluginError.code} className={ERROR_LINE}>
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

          <section aria-label="Publication queue" className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="studio-queue-heading" tabIndex={-1} className="m-0 text-base font-semibold">
                Publication queue
              </h2>
              {publications !== null ? (
                <button type="button" className={BUTTON} onClick={() => void refreshQueue()}>
                  Refresh queue
                </button>
              ) : null}
            </div>
            {queueNotice === null ? null : (
              <p role="status" className={MUTED}>
                {queueNotice}
              </p>
            )}
            {decideBusyIds.length === 0 ? null : (
              <p role="status" className={MUTED}>
                Recording the decision…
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
                      className={`${CARD} flex min-w-0 flex-col gap-2`}
                    >
                      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
                        <strong className="min-w-0 break-words">
                          {publication.submission.name}
                        </strong>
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
                              disabled={writeInFlight}
                              onClick={() => void decide(publication, 'approve')}
                            >
                              Approve publication
                            </button>
                            <button
                              id={`studio-refuse-${publication.pendingId}`}
                              type="button"
                              className={BUTTON}
                              disabled={writeInFlight}
                              aria-expanded={refusing === publication.pendingId}
                              aria-controls={
                                refusing === publication.pendingId
                                  ? `studio-refuse-form-${publication.pendingId}`
                                  : undefined
                              }
                              onClick={() => {
                                if (refusing === publication.pendingId) {
                                  setRefusing(null)
                                  deleteRefusalReason(publication.pendingId)
                                  setReason('')
                                  setReasonError(null)
                                  return
                                }
                                setRefusing(publication.pendingId)
                                // The reason is a draft: a rail switch keeps it.
                                setReason(getRefusalReason(publication.pendingId))
                                setReasonError(null)
                              }}
                            >
                              Refuse publication
                            </button>
                          </div>
                          {refusing === publication.pendingId ? (
                            <fieldset
                              id={`studio-refuse-form-${publication.pendingId}`}
                              aria-label="Refuse publication"
                              disabled={writeInFlight}
                              className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
                              onKeyDown={(event) => {
                                if (event.key !== 'Escape') return
                                // Escape cannot cancel a decision already sent.
                                if (writeInFlight) return
                                event.preventDefault()
                                setRefusing(null)
                                deleteRefusalReason(publication.pendingId)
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
                                disabled={writeInFlight}
                                onChange={(event) => {
                                  const value = event.target.value
                                  setReason(value)
                                  setRefusalReason(publication.pendingId, value)
                                  const trimmed = value.trim()
                                  if (trimmed.length > 0 && trimmed.length <= REASON_MAX) {
                                    setReasonError(null)
                                  }
                                }}
                                aria-invalid={reasonMessage !== null}
                                aria-describedby={
                                  reasonMessage === null
                                    ? `studio-reason-count-${publication.pendingId}`
                                    : `studio-reason-count-${publication.pendingId} studio-reason-error-${publication.pendingId}`
                                }
                                className={FIELD}
                                rows={3}
                              />
                              <p
                                id={`studio-reason-count-${publication.pendingId}`}
                                className={MUTED}
                              >
                                {reasonLength}/{REASON_MAX}
                              </p>
                              {reasonMessage === null ? null : (
                                <p
                                  id={`studio-reason-error-${publication.pendingId}`}
                                  role="alert"
                                  className={ERROR_LINE}
                                >
                                  {reasonMessage}
                                </p>
                              )}
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  className={BUTTON}
                                  disabled={writeInFlight}
                                  onClick={() => void decide(publication, 'refuse')}
                                >
                                  Send refusal
                                </button>
                                <button
                                  type="button"
                                  className={BUTTON}
                                  disabled={writeInFlight}
                                  onClick={() => {
                                    setRefusing(null)
                                    deleteRefusalReason(publication.pendingId)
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
                        <div className="flex min-w-0 flex-col gap-2">
                          <p
                            role="alert"
                            data-error-code={decideErrors[publication.pendingId]?.code}
                            className={ERROR_LINE}
                          >
                            {decideErrors[publication.pendingId]?.message}
                          </p>
                          {decideErrors[publication.pendingId]?.code ===
                            'STUDIO_REVISION_CONFLICT' ||
                          decideErrors[publication.pendingId]?.code === 'STUDIO_NOT_FOUND' ? (
                            <button
                              type="button"
                              className={`${BUTTON} self-start`}
                              onClick={() => {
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
                <p role="alert" data-error-code={queueError.code} className={ERROR_LINE}>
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
          originId={editing.originId}
          onClose={closeEditor}
          onSaved={() => void loadPlugins()}
          onPublished={() => void loadQueue()}
          onWriteInFlight={setEditorWrite}
        />
      )}
    </div>
  )
}
