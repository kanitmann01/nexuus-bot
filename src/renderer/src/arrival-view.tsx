import { type FormEvent, type JSX, useCallback, useState } from 'react'
import { AI_KEY_SECRET_NAME } from '../../shared/first-run'
import { useIpcResult } from './use-ipc-result'

const FIELD_LABEL = 'text-xs font-semibold tracking-[0.08em] text-[#8f8c86] uppercase'
const TEXT_BUTTON =
  'cursor-pointer rounded-md border border-[#2c2f35] bg-transparent px-2.5 py-1 text-xs text-[#c9c6bf] transition-colors hover:border-[#3a3e46] hover:text-[#f4f2ed] disabled:cursor-not-allowed disabled:opacity-50'
const KEY_INPUT =
  'w-full rounded-[10px] border border-[#2c2f35] bg-[#0b0c0e] px-3.5 py-2.5 text-sm text-[#f4f2ed] outline-none transition-colors placeholder:text-[#5f5d58] focus:border-[#7c6a4f]'

const AI_KEY_INPUT_ID = 'ai-key'
const AI_KEY_ERROR_ID = 'ai-key-error'

/** What the user did with the data source, kept apart from what was read. */
type SourceChoice =
  | { readonly kind: 'unchosen' }
  | { readonly kind: 'default' }
  | { readonly kind: 'folder'; readonly path: string }

export interface ArrivalViewProps {
  /** Called once the key and the data source are both stored. */
  onComplete: () => void
}

/**
 * The only first-run asks: the AI key and the folder the agent reads. The key
 * goes through the encrypted secret channel; nothing is kept in local storage.
 */
export function ArrivalView({ onComplete }: ArrivalViewProps): JSX.Element {
  const [apiKey, setApiKey] = useState('')
  const [sourceChoice, setSourceChoice] = useState<SourceChoice>({ kind: 'unchosen' })
  const [sourceAttempt, setSourceAttempt] = useState(0)
  const [validationError, setValidationError] = useState<string | null>(null)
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
    if (key.length === 0) {
      setValidationError('Enter your AI key to continue.')
      return
    }

    setValidationError(null)
    setFormError(null)
    setSubmitting(true)

    try {
      const secret = await window.desk.setSecret(AI_KEY_SECRET_NAME, key)
      if (!secret.ok) {
        setFormError(secret.error.message)
        return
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
    <main className="flex min-h-full items-center justify-center px-6 py-10">
      <form
        onSubmit={handleSubmit}
        noValidate
        aria-label="Arrival"
        className="flex w-full max-w-[520px] flex-col gap-7 rounded-[18px] border border-[#23252a] bg-[linear-gradient(180deg,#16181c,#101114)] px-8 py-9"
      >
        <header className="flex flex-col gap-2">
          <span
            className="mb-1 size-[26px] rounded-[8px] bg-[radial-gradient(circle_at_30%_30%,#d9c8a9,#7c6a4f_70%)]"
            aria-hidden="true"
          />
          <h1 className="m-0 text-[26px] font-semibold tracking-[-0.01em]">Arrival</h1>
          <p className="m-0 text-sm leading-[1.6] text-[#a7a49d]">
            Two things and your desk is ready: the key that powers the agent and the data it should
            read.
          </p>
        </header>

        <div className="flex flex-col gap-2">
          <label htmlFor={AI_KEY_INPUT_ID} className={FIELD_LABEL}>
            AI key
          </label>
          <input
            id={AI_KEY_INPUT_ID}
            type="password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder="Paste your provider key"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={validationError !== null}
            aria-describedby={validationError ? AI_KEY_ERROR_ID : undefined}
            className={KEY_INPUT}
          />
          {validationError ? (
            <p id={AI_KEY_ERROR_ID} role="alert" className="m-0 text-xs text-[#d8a48f]">
              {validationError}
            </p>
          ) : (
            <p className="m-0 text-xs text-[#6c6a65]">
              Stored encrypted on this machine. It is never written in plaintext.
            </p>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <span className={FIELD_LABEL}>Data source</span>

          {dataSource.status === 'loading' ? (
            <p role="status" className="m-0 text-sm text-[#8f8c86]">
              Reading the data source…
            </p>
          ) : null}

          {dataSource.status === 'error' ? (
            <div className="flex flex-col items-start gap-2">
              <p
                role="alert"
                data-error-code={dataSource.error.code}
                className="m-0 text-sm text-[#d8a48f]"
              >
                {dataSource.error.message}
              </p>
              <button
                type="button"
                className={TEXT_BUTTON}
                onClick={() => setSourceAttempt((value) => value + 1)}
              >
                Try again
              </button>
            </div>
          ) : null}

          {dataSource.status === 'success' ? (
            <>
              <div className="flex items-center gap-3 rounded-[10px] border border-[#2c2f35] bg-[#0b0c0e] px-3.5 py-2.5">
                <p
                  className="m-0 min-w-0 flex-1 truncate text-sm text-[#c9c6bf]"
                  title={currentSource ?? ''}
                >
                  {sourceChoice.kind === 'default'
                    ? 'Default app data folder'
                    : (currentSource ?? 'Default app data folder')}
                </p>
                <button type="button" className={TEXT_BUTTON} onClick={() => void chooseFolder()}>
                  Choose folder
                </button>
              </div>
              {usingDefault ? (
                <p className="m-0 text-xs text-[#6c6a65]">
                  The default keeps everything in Nexuus.
                </p>
              ) : (
                <button
                  type="button"
                  className={`${TEXT_BUTTON} self-start border-0 px-0`}
                  onClick={() => setSourceChoice({ kind: 'default' })}
                >
                  Use the default folder
                </button>
              )}
            </>
          ) : null}
        </div>

        {formError ? (
          <p role="alert" className="m-0 text-sm text-[#d8a48f]">
            {formError}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={submitting || !sourceReady}
          className="cursor-pointer rounded-[10px] border-0 bg-[#d9c8a9] px-4 py-2.5 text-sm font-semibold text-[#191a1c] transition-colors hover:bg-[#e8dcc6] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {submitting ? 'Saving…' : 'Enter the desk'}
        </button>
      </form>
    </main>
  )
}
