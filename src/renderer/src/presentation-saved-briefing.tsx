import { type JSX, useCallback, useEffect, useRef, useState } from 'react'
import type { IpcError } from '../../shared/ipc-contract'
import {
  type PresentationWording,
  presentationWordingSchema,
  type SavedPresentationDraft,
} from '../../shared/presentation'
import { BUTTON } from './control-styles'

const CAPTION = 'm-0 text-sm leading-relaxed text-[var(--muted)]'

type SavedDraftState =
  | { status: 'loading' }
  | { status: 'ready'; draft: SavedPresentationDraft | null }
  | { status: 'unavailable'; message: string }

/**
 * The shelf holds only explicit saves. Share the Builder's busy guard with
 * source and PDF operations; ignore obsolete loads and unmounted replies.
 */
export function useSavedBriefing({
  wording,
  perform,
  onNotice,
  onError,
  onRestore,
}: {
  wording: PresentationWording
  perform: (label: string, action: () => Promise<void>) => Promise<void>
  onNotice: (message: string) => void
  onError: (problem: IpcError) => void
  onRestore: (record: SavedPresentationDraft) => void
}) {
  const [state, setState] = useState<SavedDraftState>({ status: 'loading' })
  const mounted = useRef(false)
  const requestId = useRef(0)
  const refresh = useCallback(async (): Promise<void> => {
    const request = ++requestId.current
    const current = () => mounted.current && requestId.current === request
    setState({ status: 'loading' })
    try {
      const result = await window.desk.getSavedPresentationDraft()
      if (!current()) return
      setState(
        result.ok
          ? { status: 'ready', draft: result.data }
          : { status: 'unavailable', message: result.error.message },
      )
    } catch {
      if (current())
        setState({
          status: 'unavailable',
          message: 'The saved draft could not be checked. Try again.',
        })
    }
  }, [])

  useEffect(() => {
    mounted.current = true
    void refresh()
    return () => {
      mounted.current = false
      requestId.current++
    }
  }, [refresh])

  const parsed = presentationWordingSchema.safeParse(wording)
  const fail = (problem: IpcError): void => {
    if (problem.code === 'PRESENTATION_DRAFT_CHANGED') {
      setState({ status: 'unavailable', message: 'Check the saved draft before trying again.' })
    }
    onError(problem)
  }

  const save = (): void => {
    if (!parsed.success || state.status !== 'ready') return
    const expectedRevision = state.draft?.revision ?? null
    void perform('Saving briefing draft…', async () => {
      const result = await window.desk.savePresentationDraft({
        expectedRevision,
        wording: parsed.data,
      })
      if (!mounted.current) return
      if (!result.ok) return fail(result.error)
      setState({ status: 'ready', draft: result.data })
      onNotice('Draft saved on this desk. Sources and review were not saved.')
    })
  }

  const restore = (record: SavedPresentationDraft): void => {
    void perform('Checking saved draft…', async () => {
      const result = await window.desk.getSavedPresentationDraft()
      if (!mounted.current) return
      if (!result.ok) return fail(result.error)
      if (result.data?.revision !== record.revision) {
        setState({ status: 'ready', draft: result.data })
        onError({
          code: 'PRESENTATION_DRAFT_CHANGED',
          message: 'The saved draft changed. Confirm the latest copy before restoring it.',
        })
        return
      }
      onRestore(result.data)
    })
  }

  const discard = (record: SavedPresentationDraft): void => {
    void perform('Discarding saved draft…', async () => {
      const result = await window.desk.discardSavedPresentationDraft({
        expectedRevision: record.revision,
      })
      if (!mounted.current) return
      if (!result.ok) return fail(result.error)
      setState({ status: 'ready', draft: null })
      onNotice('Saved draft discarded. Your current wording was not changed.')
    })
  }
  return {
    draft: state.status === 'ready' ? state.draft : null,
    canSave: state.status === 'ready' && parsed.success,
    hasWorkingWording: parsed.success,
    error: state.status === 'unavailable' ? state.message : null,
    refresh,
    save,
    restore,
    discard,
  }
}

export function SavedBriefingShelf({
  record,
  busy,
  working,
  restore,
  discard,
}: {
  record: SavedPresentationDraft
  busy: boolean
  working: boolean
  restore: (record: SavedPresentationDraft) => void
  discard: (record: SavedPresentationDraft) => void
}): JSX.Element {
  const [choice, setChoice] = useState<'restore' | 'discard'>()
  const restoreButton = useRef<HTMLButtonElement>(null)
  const discardButton = useRef<HTMLButtonElement>(null)
  const focusConfirmation = useCallback((node: HTMLParagraphElement | null) => {
    node?.focus()
  }, [])

  return (
    <section
      aria-label="Saved briefing draft"
      className="grid min-w-0 gap-3 rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface)] p-4"
    >
      <p className="m-0 text-sm [overflow-wrap:anywhere]">
        Draft saved on this desk{record.wording.title ? `: ${record.wording.title}` : '.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          ref={restoreButton}
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() => {
            if (working) setChoice('restore')
            else restore(record)
          }}
        >
          Restore saved draft
        </button>
        <button
          ref={discardButton}
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() => setChoice('discard')}
        >
          Discard saved draft
        </button>
      </div>
      {choice ? (
        <fieldset aria-label="Confirm draft change" className="m-0 grid gap-2 border-0 p-0">
          <p
            ref={focusConfirmation}
            tabIndex={-1}
            className="m-0 text-sm leading-relaxed text-[var(--muted)]"
          >
            {choice === 'restore'
              ? 'Restoring replaces your current wording and clears your evidence choices.'
              : 'This removes the saved copy. Your current wording stays.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={BUTTON}
              disabled={busy}
              onClick={() => {
                setChoice(undefined)
                if (choice === 'restore') restore(record)
                else discard(record)
              }}
            >
              {choice === 'restore' ? 'Replace current wording' : 'Discard saved copy'}
            </button>
            <button
              type="button"
              className={BUTTON}
              onClick={() => {
                setChoice(undefined)
                const origin = choice === 'restore' ? restoreButton : discardButton
                origin.current?.focus()
              }}
            >
              {choice === 'restore' ? 'Keep current wording' : 'Keep saved draft'}
            </button>
          </div>
        </fieldset>
      ) : null}
    </section>
  )
}

export function DraftStoreStatus({
  message,
  busy,
  refresh,
}: {
  message: string
  busy: boolean
  refresh: () => Promise<void>
}): JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className={CAPTION}>{message}</p>
      <button type="button" className={BUTTON} disabled={busy} onClick={() => void refresh()}>
        Check saved draft
      </button>
    </div>
  )
}

export function SavedWordingPreview({
  wording,
}: {
  wording: PresentationWording
}): JSX.Element | null {
  if (!wording.context && !wording.nextStep) return null
  return (
    <dl className="m-0 grid gap-1 text-sm [overflow-wrap:anywhere]">
      {wording.context ? (
        <>
          <dt className="font-medium">Opening context</dt>
          <dd className={CAPTION}>{wording.context}</dd>
        </>
      ) : null}
      {wording.nextStep ? (
        <>
          <dt className="font-medium">Recommendation or next step</dt>
          <dd className={CAPTION}>{wording.nextStep}</dd>
        </>
      ) : null}
    </dl>
  )
}
