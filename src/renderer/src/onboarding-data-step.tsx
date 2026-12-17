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
  readonly onSkip?: (() => void) | undefined
  readonly finishing?: boolean
}

/**
 * Step one: the workbook folder. It keeps the existing folder picker and its
 * read-only inspection, and offers the labelled sample desk beside it. Nothing
 * is written until Continue, and the sample is never seeded without a click.
 */
export function DataStep({
  onContinue,
  onBack,
  onSkip,
  finishing = false,
}: DataStepProps): JSX.Element {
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
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-2xl font-semibold tracking-tight sm:text-3xl">
          Bring in your sources
        </h2>
        <p className="m-0 text-sm leading-relaxed text-[var(--text-2)]">
          Choose a folder or try fictional data. Change sources later in Settings.
        </p>
      </div>

      <ul aria-label="Sources you can use" className="m-0 grid list-none gap-2 p-0">
        {[
          ['Workbook', 'Read updates from a folder you choose.'],
          ['Calendar', 'See upcoming commitments from a calendar file.'],
          ['Mail', 'Review messages from a local mail folder.'],
        ].map(([name, description]) => (
          <li
            key={name}
            className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface-2)] px-3 py-2"
          >
            <span className="text-sm font-semibold">{name}</span>
            <span className="text-xs leading-relaxed text-[var(--text-2)]">{description}</span>
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap items-center gap-2">
        {dataSource.status === 'success' ? (
          <>
            <button
              type="button"
              className={PRIMARY}
              disabled={applying || finishing}
              onClick={() => void chooseFolder()}
            >
              Choose folder
            </button>
            <button
              type="button"
              className={`${BUTTON} border-[var(--accent)]`}
              disabled={applying || finishing}
              aria-pressed={choice.kind === 'sample'}
              onClick={() => setChoice({ kind: 'sample' })}
            >
              Use the sample desk
            </button>
          </>
        ) : null}
        {onSkip ? (
          <button
            type="button"
            className={BUTTON}
            disabled={applying || finishing}
            onClick={onSkip}
          >
            {finishing ? 'Saving…' : 'Set up later'}
          </button>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <span className={FIELD_LABEL}>
          {choice.kind === 'sample' ? 'Sample desk selected' : 'Workbook folder'}
        </span>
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
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface-2)] px-3 py-1.5">
              {choice.kind === 'sample' ? (
                <p className="m-0 min-w-0 flex-1 text-xs leading-relaxed text-[var(--text-2)]">
                  Continue to load the fictional workbook, calendar and inbox.
                </p>
              ) : (
                <p
                  className="m-0 min-w-0 flex-1 truncate text-sm text-[var(--text-2)]"
                  title={path ?? ''}
                >
                  {choice.kind === 'default'
                    ? 'Default app data folder'
                    : (path ?? 'Default app data folder')}
                </p>
              )}
              {usingDefault ? null : (
                <button
                  type="button"
                  className={`${BUTTON} px-2 py-1 text-xs`}
                  disabled={applying || finishing}
                  onClick={() => setChoice({ kind: 'default' })}
                >
                  Use the default folder
                </button>
              )}
            </div>
            {choice.kind === 'sample' ? null : <SourceCheck path={path} />}
            <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
              No cloud account. Nexuus reads your source files without moving or changing them.
            </p>
          </>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="m-0 text-sm text-[var(--bad)]">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap justify-end gap-2">
        {onBack ? (
          <button
            type="button"
            className={BUTTON}
            disabled={applying || finishing}
            onClick={onBack}
          >
            Back
          </button>
        ) : null}
        <button
          type="button"
          className={PRIMARY}
          disabled={applying || finishing || dataSource.status !== 'success'}
          onClick={() => void apply()}
        >
          {applying ? 'Saving…' : 'Continue'}
        </button>
      </div>
    </div>
  )
}
