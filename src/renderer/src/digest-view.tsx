import { type FormEvent, type JSX, useCallback, useState } from 'react'
import { type Digest, MAX_COMMITMENT_TEXT } from '../../shared/digest'
import type { IpcError, IpcResult } from '../../shared/ipc-contract'
import { useIpcResult } from './use-ipc-result'

const formatAt = (at: number): string =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(at)

const SOURCE_LABEL = {
  workbook: 'Workbook',
  calendar: 'Calendar',
  mail: 'Mail',
} as const

const bridgeFailure: IpcError = { code: 'INTERNAL', message: 'The main process did not respond.' }

/**
 * The digest: open commitments and the changes the stores reported, in one
 * card. A commitment can be added, finished or set aside here, and every
 * change is written to its store before the list is read again - so it is
 * still there after a relaunch.
 */
export function DigestView(): JSX.Element {
  const [revision, setRevision] = useState(0)
  const [text, setText] = useState('')
  const [pending, setPending] = useState(false)
  const [problem, setProblem] = useState<IpcError | null>(null)
  const getDigest = useCallback(() => {
    // `revision` is read on purpose: a change must change the callback identity.
    void revision
    return window.desk.getDigest()
  }, [revision])
  const digest = useIpcResult(getDigest, { label: 'Reading your digest' })
  const refresh = (): void => setRevision((value) => value + 1)

  /** Run one mutation, then re-read only when the store accepted it. */
  const mutate = async (call: () => Promise<IpcResult<unknown>>): Promise<boolean> => {
    setPending(true)
    setProblem(null)
    try {
      const result = await call()
      if (!result.ok) {
        setProblem(result.error)
        return false
      }
      refresh()
      return true
    } catch {
      setProblem(bridgeFailure)
      return false
    } finally {
      setPending(false)
    }
  }

  const add = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const value = text.trim()
    if (value === '') return
    void mutate(() => window.desk.addCommitment({ text: value })).then((accepted) => {
      if (accepted) setText('')
    })
  }

  if (digest.status === 'loading') {
    return (
      <p role="status" className="m-0 text-sm text-[var(--muted)]">
        Reading your digest…
      </p>
    )
  }

  if (digest.status === 'error') {
    return (
      <section aria-label="Digest" data-digest-state="error" className="max-w-[620px] text-sm">
        <p role="alert" data-error-code={digest.error.code} className="m-0 text-[var(--bad)]">
          The digest could not be read. {digest.error.message}
        </p>
        <button type="button" onClick={refresh} className="mt-3">
          Try again
        </button>
      </section>
    )
  }

  const data: Digest = digest.data
  const empty = data.commitments.length === 0 && data.changes.length === 0

  return (
    <section
      aria-label="Digest"
      data-digest-state="success"
      className="max-w-[620px] text-sm leading-relaxed"
    >
      <h2 className="mt-0 mb-2 text-base font-semibold">Digest</h2>
      <p className="m-0 text-sm leading-[1.6] text-[var(--text-2)]">{data.note}</p>

      <form onSubmit={add} className="mt-4 flex items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-[var(--muted)]">
          Add a commitment
          <input
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={MAX_COMMITMENT_TEXT}
            className="rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]"
          />
        </label>
        <button type="submit" disabled={pending || text.trim() === ''}>
          Add
        </button>
      </form>

      {problem === null ? null : (
        <p role="alert" data-error-code={problem.code} className="mt-3 mb-0 text-[var(--bad)]">
          {problem.message}
        </p>
      )}

      {empty ? (
        <p className="mt-4 mb-0 text-[var(--muted)]">
          Nothing is on you today. It stays empty until a commitment or a change arrives.
        </p>
      ) : null}

      {data.commitments.length > 0 ? (
        <ul aria-label="Commitments" className="mt-5 mb-0 flex list-none flex-col gap-2 p-0">
          {data.commitments.map((commitment) => (
            <li
              key={commitment.id}
              className="flex items-center justify-between gap-3 rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface-2)] px-3 py-2"
            >
              <span className="min-w-0 text-[var(--text)]">{commitment.text}</span>
              <span className="flex shrink-0 gap-1">
                <button
                  type="button"
                  disabled={pending}
                  aria-label={`Complete ${commitment.text}`}
                  onClick={() =>
                    void mutate(() => window.desk.completeCommitment({ id: commitment.id }))
                  }
                >
                  Complete
                </button>
                <button
                  type="button"
                  disabled={pending}
                  aria-label={`Dismiss ${commitment.text}`}
                  onClick={() =>
                    void mutate(() => window.desk.dismissCommitment({ id: commitment.id }))
                  }
                >
                  Dismiss
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {data.changes.length > 0 ? (
        <ul aria-label="Digest changes" className="mt-5 mb-0 flex list-none flex-col gap-3 p-0">
          {data.changes.map((change) => (
            <li key={change.key} data-source={change.source} className="flex flex-col gap-0.5">
              <div className="flex items-baseline justify-between gap-3">
                <p className="m-0 font-medium text-[var(--text)]">{change.title}</p>
                {change.allDay ? (
                  <span className="shrink-0 text-xs text-[var(--muted)]">All day</span>
                ) : change.at === null ? null : (
                  <time
                    dateTime={new Date(change.at).toISOString()}
                    className="shrink-0 text-xs text-[var(--muted)]"
                  >
                    {formatAt(change.at)}
                  </time>
                )}
              </div>
              <p className="m-0 text-xs leading-[1.5] text-[var(--muted)]">
                <span className="text-[var(--text-2)]">
                  {SOURCE_LABEL[change.source]}
                  {change.detail ? ' · ' : null}
                </span>
                {change.detail}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
