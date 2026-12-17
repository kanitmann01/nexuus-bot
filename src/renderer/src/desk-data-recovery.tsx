import { type JSX, useState } from 'react'
import { BUTTON } from './control-styles'

/**
 * The way back when the desk has no readable workbook. It lives on the Desk, so
 * a first run that skipped setup is never a dead end: choose a folder, or go
 * straight to the labelled sample.
 */
export function DeskDataRecovery({
  onChanged,
  onSampleActivated,
}: {
  readonly onChanged: () => void
  readonly onSampleActivated?: (origin: HTMLButtonElement) => void
}): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async (
    action: () => Promise<{
      ok: boolean
      changed?: boolean
      message?: string
      sampleFocusOrigin?: HTMLButtonElement | undefined
    }>,
  ): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await action()
      if (!result.ok) {
        setError(result.message ?? 'That could not be saved.')
        return
      }
      // A cancelled picker is not a change: nothing was written and nothing needs a reload.
      if (result.changed !== false) {
        if (result.sampleFocusOrigin && onSampleActivated)
          onSampleActivated(result.sampleFocusOrigin)
        else onChanged()
      }
    } catch {
      setError('The main process did not respond.')
    } finally {
      setBusy(false)
    }
  }

  const chooseFolder = (): Promise<void> =>
    run(async () => {
      const picked = await window.desk.pickDataSource()
      if (!picked.ok) return { ok: false, message: picked.error.message }
      if (picked.data.path === null) return { ok: true, changed: false }
      const stored = await window.desk.setDataSource(picked.data.path)
      if (!stored.ok) return { ok: false, message: stored.error.message }
      const cleared = await window.desk.clearSampleDesk()
      return cleared.ok ? { ok: true } : { ok: false, message: cleared.error.message }
    })

  const chooseSample = (button: HTMLButtonElement): Promise<void> => {
    const origin = document.activeElement === button ? button : null
    return run(async () => {
      const used = await window.desk.activateSampleDesk()
      return used.ok
        ? { ok: true, sampleFocusOrigin: origin ?? undefined }
        : { ok: false, message: used.error.message }
    })
  }

  return (
    <div className="mt-4 flex flex-col gap-2 rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface-2)] px-3.5 py-3">
      <p className="m-0 text-xs leading-relaxed text-[var(--text-2)]">
        No workbook is set up yet. Choose the folder Nexuus should read, or try the labelled sample
        desk.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() => void chooseFolder()}
        >
          Choose folder
        </button>
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={(event) => void chooseSample(event.currentTarget)}
        >
          Use the sample desk
        </button>
      </div>
      {error ? (
        <p role="alert" className="m-0 text-xs text-[var(--bad)]">
          {error}
        </p>
      ) : null}
    </div>
  )
}
