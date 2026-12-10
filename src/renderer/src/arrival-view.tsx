import { type FormEvent, type JSX, useCallback, useEffect, useRef, useState } from 'react'
import { AI_KEY_SECRET_NAME } from '../../shared/first-run'
import { BUTTON } from './control-styles'
import FaceSlot from './face/FaceSlot'
import { useIpcResult } from './use-ipc-result'

const FIELD_LABEL = 'text-xs font-semibold tracking-[0.08em] text-[var(--muted)] uppercase'
const KEY_INPUT =
  'w-full rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface)] px-3.5 py-2.5 text-sm text-[var(--text)] transition-colors motion-reduce:transition-none placeholder:text-[var(--faint)] focus:border-[var(--focus)]'

const AI_KEY_INPUT_ID = 'ai-key'
const AI_KEY_OPTIONAL_ID = 'ai-key-optional'

/** Plain words for the workbook inspection; a path or header names never lead. */
const CHECK_COPY = {
  found: 'Workbook found.',
  missing: 'No workbook in this folder yet.',
  oversized: 'The workbook here is too large to read.',
  malformed: 'The workbook here can’t be read.',
  unreadable: 'The workbook here can’t be read right now.',
} as const

/** What the user did with the data source, kept apart from what was read. */
type SourceChoice =
  | { readonly kind: 'unchosen' }
  | { readonly kind: 'default' }
  | { readonly kind: 'folder'; readonly path: string }

export interface ArrivalViewProps {
  /** Called once the key (if any), the data source and the arrival marker are stored. */
  onComplete: () => void
}

/**
 * The workbook inspection shown on the data source row. It is information
 * only: a missing or broken workbook never disables entering the desk.
 */
function SourceCheck({ path }: { readonly path: string | null }): JSX.Element {
  const [attempt, setAttempt] = useState(0)
  const region = useRef<HTMLDivElement>(null)
  const restoreFocus = useRef(false)
  const check = useCallback(() => {
    // `attempt` is read on purpose: a retry must change the callback identity.
    void attempt
    return window.desk.checkDataSource(path)
  }, [path, attempt])
  const result = useIpcResult(check)

  // The retry button unmounts with the error; put focus back on the settled row
  // so keyboard users are not dropped to the document body.
  useEffect(() => {
    if (restoreFocus.current && result.status !== 'loading') {
      restoreFocus.current = false
      region.current?.focus()
    }
  }, [result.status])

  const retry = (): void => {
    restoreFocus.current = true
    setAttempt((value) => value + 1)
  }

  const copy =
    result.status !== 'success'
      ? null
      : result.data.status === 'found'
        ? CHECK_COPY.found
        : result.data.status === 'missing'
          ? CHECK_COPY.missing
          : result.data.reason === 'oversized'
            ? CHECK_COPY.oversized
            : result.data.reason === 'malformed'
              ? CHECK_COPY.malformed
              : CHECK_COPY.unreadable

  return (
    <div ref={region} tabIndex={-1} className="flex flex-col gap-2 focus:outline-none">
      {result.status === 'loading' ? (
        <p role="status" className="m-0 text-xs text-[var(--muted)]">
          Checking the folder…
        </p>
      ) : null}

      {result.status === 'error' ? (
        <>
          <p
            role="alert"
            data-error-code={result.error.code}
            className="m-0 text-xs text-[var(--bad)]"
          >
            {result.error.message}
          </p>
          <button type="button" className={`${BUTTON} self-start`} onClick={retry}>
            Try again
          </button>
        </>
      ) : null}

      {copy === null ? null : (
        <p role="status" className="m-0 text-xs text-[var(--muted)]">
          {copy}
        </p>
      )}
    </div>
  )
}

/**
 * The only first-run asks: the AI key and the folder the agent reads. The key
 * is optional - a model call asks for it when it needs one - and goes through
 * the encrypted secret channel; nothing is kept in local storage.
 */
export function ArrivalView({ onComplete }: ArrivalViewProps): JSX.Element {
  const [apiKey, setApiKey] = useState('')
  const [sourceChoice, setSourceChoice] = useState<SourceChoice>({ kind: 'unchosen' })
  const [sourceAttempt, setSourceAttempt] = useState(0)
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const getDataSource = useCallback(() => {
    // `sourceAttempt` is read on purpose: a retry must change the callback
    // identity so useIpcResult runs the request again.
    void sourceAttempt
    return window.desk.getDataSource()
  }, [sourceAttempt])
  const dataSource = useIpcResult(getDataSource)
  const sourceReady = dataSource.status === 'success'

  const readSource = sourceReady ? dataSource.data.path : null
  const currentSource =
    sourceChoice.kind === 'folder'
      ? sourceChoice.path
      : sourceChoice.kind === 'unchosen'
        ? readSource
        : null
  const usingDefault =
    sourceChoice.kind === 'default' ||
    (sourceChoice.kind === 'unchosen' && sourceReady && dataSource.data.isDefault)

  const chooseFolder = async (): Promise<void> => {
    setFormError(null)
    try {
      const result = await window.desk.pickDataSource()
      if (!result.ok) {
        setFormError(result.error.message)
        return
      }
      if (result.data.path !== null) {
        setSourceChoice({ kind: 'folder', path: result.data.path })
      }
    } catch {
      setFormError('The main process did not respond.')
    }
  }

  const submit = async (): Promise<void> => {
    if (submitting || !sourceReady) {
      return
    }

    const key = apiKey.trim()
    setFormError(null)
    setSubmitting(true)

    try {
      if (key.length > 0) {
        const secret = await window.desk.setSecret(AI_KEY_SECRET_NAME, key)
        if (!secret.ok) {
          setFormError(secret.error.message)
          return
        }
      }

      // Null only when the user explicitly chose the default; an untouched
      // source keeps whatever folder was already stored.
      const sourcePath =
        sourceChoice.kind === 'folder'
          ? sourceChoice.path
          : sourceChoice.kind === 'default'
            ? null
            : dataSource.data.path
      const source = await window.desk.setDataSource(sourcePath)
      if (!source.ok) {
        setFormError(source.error.message)
        return
      }

      // Entering the desk is what ends first run, with or without a key.
      const arrival = await window.desk.completeArrival()
      if (!arrival.ok) {
        setFormError(arrival.error.message)
        return
      }

      onComplete()
    } catch {
      setFormError('The main process did not respond.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    void submit()
  }

  return (
    <main className="flex h-full items-start justify-center overflow-y-auto px-6 py-10">
      <form
        onSubmit={handleSubmit}
        noValidate
        aria-label="Arrival"
        className="my-auto flex w-full max-w-[520px] flex-col gap-5 rounded-[var(--r-modal)] border border-[var(--rule)] bg-[var(--surface-2)] px-8 py-6"
      >
        <header className="flex flex-col gap-2">
          <div className="mb-1">
            <FaceSlot slot="rail" />
          </div>
          <h1 className="m-0 text-[26px] font-semibold tracking-[-0.01em]">Arrival</h1>
        </header>

        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between gap-2">
            <label htmlFor={AI_KEY_INPUT_ID} className={FIELD_LABEL}>
              AI key
            </label>
            <span id={AI_KEY_OPTIONAL_ID} className="text-xs text-[var(--muted)]">
              Optional
            </span>
          </div>
          <input
            id={AI_KEY_INPUT_ID}
            type="password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder="Paste your provider key"
            autoComplete="off"
            spellCheck={false}
            aria-describedby={AI_KEY_OPTIONAL_ID}
            className={KEY_INPUT}
          />
        </div>

        <div className="flex flex-col gap-2">
          <span className={FIELD_LABEL}>Data source</span>

          {dataSource.status === 'loading' ? (
            <p role="status" className="m-0 text-sm text-[var(--muted)]">
              Reading the data source…
            </p>
          ) : null}

          {dataSource.status === 'error' ? (
            <div className="flex flex-col items-start gap-2">
              <p
                role="alert"
                data-error-code={dataSource.error.code}
                className="m-0 text-sm text-[var(--bad)]"
              >
                {dataSource.error.message}
              </p>
              <button
                type="button"
                className={BUTTON}
                onClick={() => setSourceAttempt((value) => value + 1)}
              >
                Try again
              </button>
            </div>
          ) : null}

          {dataSource.status === 'success' ? (
            <>
              <div className="flex items-center gap-3 rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface)] px-3.5 py-2.5">
                <p
                  className="m-0 min-w-0 flex-1 truncate text-sm text-[var(--text-2)]"
                  title={currentSource ?? ''}
                >
                  {sourceChoice.kind === 'default'
                    ? 'Default app data folder'
                    : (currentSource ?? 'Default app data folder')}
                </p>
                <button type="button" className={BUTTON} onClick={() => void chooseFolder()}>
                  Choose folder
                </button>
              </div>
              <SourceCheck
                path={
                  sourceChoice.kind === 'folder'
                    ? sourceChoice.path
                    : sourceChoice.kind === 'default'
                      ? null
                      : dataSource.data.path
                }
              />
              {usingDefault ? null : (
                <button
                  type="button"
                  className={`${BUTTON} self-start`}
                  onClick={() => setSourceChoice({ kind: 'default' })}
                >
                  Use the default folder
                </button>
              )}
            </>
          ) : null}
        </div>

        {formError ? (
          <p role="alert" className="m-0 text-sm text-[var(--bad)]">
            {formError}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={submitting || !sourceReady}
          className="cursor-pointer rounded-[var(--r-field)] border-0 bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--on-accent)] transition-colors motion-reduce:transition-none hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {submitting ? 'Saving…' : 'Enter the desk'}
        </button>
      </form>
    </main>
  )
}
