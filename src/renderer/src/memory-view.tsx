import { type JSX, useCallback, useState } from 'react'
import type { IpcError, IpcResult, MemoryEntry } from '../../shared/ipc-contract'
import { PlacePlaceholder } from './place'
import { useIpcResult } from './use-ipc-result'

const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'
const BUTTON =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--text)] disabled:cursor-default disabled:opacity-50'
const FIELD =
  'w-full rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]'

const KIND_LABEL: Readonly<Record<MemoryEntry['kind'], string>> = {
  belief: 'Belief',
  fact: 'Fact',
  preference: 'Preference',
  skill: 'Skill',
}

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`

/** A short, one-line handle for a memory, so each row's actions have a unique name. */
const snippet = (text: string): string => {
  const characters = Array.from(text)
  return characters.length <= 40 ? text : `${characters.slice(0, 39).join('')}…`
}

const BRIDGE_FAILURE: IpcError = {
  code: 'INTERNAL',
  message: 'The main process did not respond.',
}

/**
 * The Memory place: what the one agent remembers about the owner, read and
 * changed only through the existing memory IPC. Correcting and forgetting are
 * the owner's own acts, so they run on exactly the named record; an empty store
 * shows the plain not-available-yet state rather than a list of nothing.
 */
export function MemoryView(): JSX.Element {
  const [revision, setRevision] = useState(0)
  const [actionError, setActionError] = useState<IpcError | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const listMemories = useCallback(() => {
    // `revision` is read on purpose: a change must re-run the read.
    void revision
    return window.desk.listMemories({})
  }, [revision])
  const memories = useIpcResult(listMemories, { label: 'Reading what I remember' })

  const change = (id: string, request: () => Promise<IpcResult<MemoryEntry>>): void => {
    setBusy(id)
    setActionError(null)
    void request()
      .then((result) => {
        if (!result.ok) {
          setActionError(result.error)
          return
        }
        setEditing(null)
        setRevision((value) => value + 1)
      })
      .catch(() => setActionError(BRIDGE_FAILURE))
      .finally(() => setBusy(null))
  }

  if (memories.status === 'loading') {
    return (
      <p role="status" className="m-0 text-sm text-[var(--muted)]">
        Reading what I remember…
      </p>
    )
  }

  if (memories.status === 'error') {
    return (
      <p
        role="alert"
        data-error-code={memories.error.code}
        className="m-0 text-sm text-[var(--bad)]"
      >
        {memories.error.message}
      </p>
    )
  }

  if (memories.data.length === 0) {
    return (
      <PlacePlaceholder title="Memory is not available yet">
        I have not remembered anything about you yet. Once I do, it will show here and you can
        correct or forget it.
      </PlacePlaceholder>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 max-w-[620px] text-sm text-[var(--muted)]" data-agent-summary>
        Showing {plural(memories.data.length, 'thing')} I remember about you.
      </p>
      {actionError ? (
        <p
          role="alert"
          data-error-code={actionError.code}
          className="m-0 max-w-[620px] text-sm text-[var(--bad)]"
        >
          {actionError.message}
        </p>
      ) : null}
      <ul
        aria-label="What I remember"
        className="m-0 flex max-w-[620px] list-none flex-col gap-3 p-0"
      >
        {memories.data.map((entry, index) => (
          <li key={entry.id}>
            <article className={`${CARD} flex flex-col gap-2`}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-xs uppercase tracking-wide text-[var(--muted)]">
                  {KIND_LABEL[entry.kind]}
                </span>
                <div className="flex shrink-0 gap-2">
                  <button
                    type="button"
                    className={BUTTON}
                    aria-label={`Correct: ${snippet(entry.content)} (${KIND_LABEL[entry.kind]} ${index + 1})`}
                    disabled={busy !== null || editing === entry.id}
                    onClick={() => {
                      setEditing(entry.id)
                      setDraft(entry.content)
                    }}
                  >
                    Correct
                  </button>
                  <button
                    type="button"
                    className={BUTTON}
                    aria-label={`Forget: ${snippet(entry.content)} (${KIND_LABEL[entry.kind]} ${index + 1})`}
                    disabled={busy !== null}
                    onClick={() =>
                      change(entry.id, () => window.desk.forgetMemory({ id: entry.id }))
                    }
                  >
                    Forget
                  </button>
                </div>
              </div>
              {editing === entry.id ? (
                <form
                  className="flex flex-col gap-2"
                  onSubmit={(event) => {
                    event.preventDefault()
                    const content = draft.trim()
                    if (content === '') return
                    change(entry.id, () => window.desk.correctMemory({ id: entry.id, content }))
                  }}
                >
                  <label className="text-xs text-[var(--muted)]" htmlFor={`memory-${entry.id}`}>
                    Correct this memory
                  </label>
                  <input
                    id={`memory-${entry.id}`}
                    className={FIELD}
                    value={draft}
                    maxLength={2000}
                    onChange={(event) => setDraft(event.target.value)}
                  />
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      className={BUTTON}
                      disabled={busy !== null || draft.trim() === ''}
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      className={BUTTON}
                      aria-label="Cancel correction"
                      onClick={() => setEditing(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <p className="m-0 break-words text-sm leading-[1.6] text-[var(--text-2)]">
                    {entry.content}
                  </p>
                  {entry.reason ? (
                    <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
                      Why I kept it: {entry.reason}
                    </p>
                  ) : null}
                </>
              )}
            </article>
          </li>
        ))}
      </ul>
    </div>
  )
}
