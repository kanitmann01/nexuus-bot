import type { JSX } from 'react'
import { BUTTON } from './control-styles'

const PRIMARY =
  'cursor-pointer rounded-[var(--r-field)] border-0 bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--on-accent)] transition-colors motion-reduce:transition-none hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60'

export interface ExtrasStepProps {
  readonly connectionSkipped: boolean
  readonly finishing: boolean
  readonly onFinish: () => void
  readonly onBack: () => void
}

/**
 * Step three: mail and calendar. Neither is needed to see the desk, so the step
 * names them plainly and gets out of the way instead of offering dead controls.
 */
export function ExtrasStep({
  connectionSkipped,
  finishing,
  onFinish,
  onBack,
}: ExtrasStepProps): JSX.Element {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-base font-semibold">Mail and calendar</h2>
        <p className="m-0 text-sm leading-relaxed text-[var(--text-2)]">
          Both are optional and can wait until you have seen the desk.
        </p>
      </div>

      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        <li className="rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface-2)] px-3.5 py-3">
          <p className="m-0 text-sm text-[var(--text)]">Mail</p>
          <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
            Not connected. You can connect a mail folder later in Settings.
          </p>
        </li>
        <li className="rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface-2)] px-3.5 py-3">
          <p className="m-0 text-sm text-[var(--text)]">Calendar</p>
          <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
            Not connected. You can add a calendar file later in Settings.
          </p>
        </li>
      </ul>

      {connectionSkipped ? (
        <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
          AI is not connected yet. The desk works without it, and you can connect it from the desk
          whenever you want.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className={BUTTON} onClick={onBack}>
          Back
        </button>
        <button type="button" className={PRIMARY} disabled={finishing} onClick={onFinish}>
          {finishing ? 'Opening your desk…' : 'Open my desk'}
        </button>
      </div>
    </div>
  )
}
