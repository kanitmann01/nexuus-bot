import { type JSX, useCallback, useState } from 'react'
import { BUTTON } from './control-styles'
import { FIELD_LABEL, PRIMARY } from './onboarding-styles'
import { SourceCheck } from './source-check'
import { useIpcResult } from './use-ipc-result'

type SourceChoice =
  | { readonly kind: 'unchosen' }
  | { readonly kind: 'default' }
  | { readonly kind: 'folder'; readonly path: string }
  | { readonly kind: 'sample' }

export interface DataStepProps {
  /** The data choice has been written; `notice` says what changed, if anything. */
  readonly onContinue: (notice?: string) => void
  readonly onBack?: (() => void) | undefined
}

/**
 * Step one: the workbook folder. It keeps the existing folder picker and its
 * read-only inspection, and offers the labelled sample desk beside it. Nothing
 * is written until Continue, and the sample is never seeded without a click.
 */
export function DataStep({ onContinue, onBack }: DataStepProps): JSX.Element {
  const [choice, setChoice] = useState<SourceChoice>({ kind: 'unchosen' })
  const [attempt, setAttempt] = useState(0)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const getDataSource = useCallback(() => {
    // `attempt` is read on purpose: a retry must change the callback identity.
    void attempt
    return window.desk.getDataSource()
  }, [attempt])
  const dataSource = useIpcResult(getDataSource)

  const usingDefault =
    choice.kind === 'default' ||
    (choice.kind === 'unchosen' && dataSource.status === 'success' && dataSource.data.isDefault)
  const path =
    choice.kind === 'folder'
      ? choice.path
      : choice.kind === 'sample' || choice.kind === 'default'
        ? null
        : dataSource.status === 'success'
          ? dataSource.data.path
          : null

  const chooseFolder = async (): Promise<void> => {
    setError(null)
    try {
      const result = await window.desk.pickDataSource()
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      if (result.data.path !== null) setChoice({ kind: 'folder', path: result.data.path })
    } catch {
      setError('The main process did not respond.')
    }
  }

  const clearSamples = async (): Promise<{ ok: boolean; cleared: boolean; message?: string }> => {
    const cleared = await window.desk.clearSampleDesk()
    if (!cleared.ok) return { ok: false, cleared: false, message: cleared.error.message }
    return { ok: true, cleared: cleared.data.cleared }
  }

  const apply = async (): Promise<void> => {
    if (applying) return
    setError(null)
    setApplying(true)
    try {
      if (choice.kind === 'sample') {
        const used = await window.desk.activateSampleDesk()
        if (!used.ok) {
          setError(used.error.message)
          return
        }
        onContinue('Sample desk ready. Everything it shows is labelled.')
        return
      }
      if (choice.kind === 'folder' || choice.kind === 'default') {
        const stored = await window.desk.setDataSource(
          choice.kind === 'folder' ? choice.path : null,
        )
        if (!stored.ok) {
          setError(stored.error.message)
          return
        }
        const samples = await clearSamples()
        if (!samples.ok) {
          setError(samples.message ?? 'The sample data could not be cleared.')
          return
        }
        if (samples.cleared) {
          onContinue(`Samples cleared. Reading ${stored.data.path}.`)
          return
        }
      }
      onContinue()
    } catch {
      setError('The main process did not respond.')
    } finally {
      setApplying(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-base font-semibold">Your data</h2>
        <p className="m-0 text-sm leading-relaxed text-[var(--text-2)]">
          Choose the folder holding the workbook Nexuus should read.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <span className={FIELD_LABEL}>Workbook folder</span>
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
            <button type="button" className={BUTTON} onClick={() => setAttempt((v) => v + 1)}>
              Try again
            </button>
          </div>
        ) : null}
        {dataSource.status === 'success' ? (
          <>
            <div className="flex items-center gap-3 rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface-2)] px-3.5 py-2.5">
              <p
                className="m-0 min-w-0 flex-1 truncate text-sm text-[var(--text-2)]"
                title={choice.kind === 'sample' ? '' : (path ?? '')}
              >
                {choice.kind === 'sample'
                  ? 'Sample desk'
                  : choice.kind === 'default'
                    ? 'Default app data folder'
                    : (path ?? 'Default app data folder')}
              </p>
              <button type="button" className={BUTTON} onClick={() => void chooseFolder()}>
                Choose folder
              </button>
            </div>
            {choice.kind === 'sample' ? null : <SourceCheck path={path} />}
            {usingDefault ? null : (
              <button
                type="button"
                className={`${BUTTON} self-start`}
                onClick={() => setChoice({ kind: 'default' })}
              >
                Use the default folder
              </button>
            )}
            <button
              type="button"
              className={`${BUTTON} self-start`}
              aria-pressed={choice.kind === 'sample'}
              onClick={() => setChoice({ kind: 'sample' })}
            >
              Use the sample desk
            </button>
            {choice.kind === 'sample' ? (
              <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
                A small labelled workbook and a few inbox lines. Nothing here is your real work.
              </p>
            ) : null}
            <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
              Read-only. Nexuus reads this folder and keeps its own snapshot. It never changes your
              files.
            </p>
          </>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="m-0 text-sm text-[var(--bad)]">
          {error}
        </p>
      ) : null}

      <div className="sticky bottom-0 flex justify-end gap-2 bg-[var(--surface)] pt-2">
        {onBack ? (
          <button type="button" className={BUTTON} disabled={applying} onClick={onBack}>
            Back
          </button>
        ) : null}
        <button
          type="button"
          className={PRIMARY}
          disabled={applying || dataSource.status !== 'success'}
          onClick={() => void apply()}
        >
          {applying ? 'Saving…' : 'Continue'}
        </button>
      </div>
    </div>
  )
}
