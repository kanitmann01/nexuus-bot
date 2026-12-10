import { type FormEvent, type JSX, useCallback, useId, useState } from 'react'
import {
  type Digest,
  MAX_COMMITMENT_TEXT,
  MAX_OMIT_ENTRIES,
  MAX_OMIT_ENTRY,
} from '../../shared/digest'
import type { IpcError, IpcResult } from '../../shared/ipc-contract'
import type { WorkSourceId } from '../../shared/work-view'
import { useIpcResult } from './use-ipc-result'

const formatAt = (at: number): string =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(at)

const SOURCE_LABEL: Record<WorkSourceId, string> = {
  workbook: 'Workbook',
  calendar: 'Calendar',
  mail: 'Mail',
}

const NO_ENTRIES: readonly string[] = []

/**
 * The entries a request may name. An entry that cannot be named - empty, or
 * longer than the contract allows - is simply not omitted: it may render twice,
 * which beats failing the whole digest as INVALID_PAYLOAD.
 */
const requestEntries = (entries: readonly string[]): string[] =>
  entries
    .filter((entry) => entry.length > 0 && entry.length <= MAX_OMIT_ENTRY)
    .slice(0, MAX_OMIT_ENTRIES)

const bridgeFailure: IpcError = { code: 'INTERNAL', message: 'The main process did not respond.' }

/**
 * The digest: open commitments and the changes the stores reported, in one
 * card. A commitment can be added, finished or set aside here, and every
 * change is written to its store before the list is read again - so it is
 * still there after a relaunch.
 *
 * `omitEntries` names the entries another card on the same screen already
 * renders, so the same entry never appears twice. A fresh array with the same
 * contents is harmless: the request is keyed by its JSON, not its identity.
 */
export function DigestView({
  omitEntries = NO_ENTRIES,
}: {
  omitEntries?: readonly string[]
} = {}): JSX.Element {
  const [revision, setRevision] = useState(0)
  const [text, setText] = useState('')
  const [pending, setPending] = useState(false)
  const [problem, setProblem] = useState<IpcError | null>(null)
  const hintId = useId()
  // JSON keeps the callback stable for a fresh array and survives a newline in
  // an id, which a joined key would silently split.
  const omitKey = JSON.stringify(requestEntries(omitEntries))
  const getDigest = useCallback(() => {
    // `revision` is read on purpose: a change must change the callback identity.
    void revision
    return window.desk.getDigest({ omitEntries: JSON.parse(omitKey) as string[] })
  }, [revision, omitKey])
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

  // The same normalisation main applies, so the count and the cap agree with
  // what would actually be stored.
  const normalized = text.replace(/\s+/gu, ' ').trim()
  const length = [...normalized].length
  const tooLong = length > MAX_COMMITMENT_TEXT

  const add = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (normalized === '' || tooLong) return
    void mutate(() => window.desk.addCommitment({ text: normalized })).then((accepted) => {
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
  const partial = data.sources.some((source) => source.status === 'unavailable')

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
            aria-describedby={tooLong ? hintId : undefined}
            aria-invalid={tooLong}
            className="rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]"
          />
        </label>
        <button type="submit" disabled={pending || normalized === '' || tooLong}>
          Add
        </button>
      </form>
      {tooLong ? (
        <p id={hintId} className="mt-2 mb-0 text-xs text-[var(--bad)]">
          At most {MAX_COMMITMENT_TEXT} characters; this is {length}.
        </p>
      ) : null}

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

      {data.sources.length > 0 ? (
        <ul
          aria-label="Digest sources"
          className="mt-5 mb-0 flex list-none flex-col gap-1 p-0 text-xs leading-[1.5]"
        >
          {data.sources.map((source) => (
            <li
              key={source.id}
              data-source={source.id}
              data-source-status={source.status}
              className="flex gap-3"
            >
              <span className="w-[68px] shrink-0 font-medium text-[var(--text-2)]">
                {SOURCE_LABEL[source.id]}
              </span>
              <span
                className={
                  source.status === 'unavailable' ? 'text-[var(--bad)]' : 'text-[var(--muted)]'
                }
              >
                {source.status === 'unavailable' ? (
                  <span className="sr-only">Unavailable: </span>
                ) : null}
                {source.note}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {partial ? (
        <button type="button" onClick={refresh} className="mt-3">
          Try again
        </button>
      ) : null}
    </section>
  )
}
