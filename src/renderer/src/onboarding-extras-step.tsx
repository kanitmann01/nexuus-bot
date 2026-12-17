import { type JSX, useCallback } from 'react'
import { BUTTON } from './control-styles'
import { PRIMARY } from './onboarding-styles'
import { useIpcResult } from './use-ipc-result'

export interface ExtrasStepProps {
  readonly finishing: boolean
  readonly onFinish: () => void
  readonly onBack: () => void
}

const Row = ({ title, state }: { readonly title: string; readonly state: string }): JSX.Element => (
  <li className="rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface-2)] px-3.5 py-3">
    <p className="m-0 text-sm text-[var(--text)]">{title}</p>
    <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">{state}</p>
  </li>
)

/**
 * Step three: mail and calendar. Neither is needed to see the desk, so the step
 * reports the real state of each and gets out of the way instead of offering
 * dead controls.
 */
export function ExtrasStep({ finishing, onFinish, onBack }: ExtrasStepProps): JSX.Element {
  const readMail = useCallback(() => window.desk.getMailState(), [])
  const readCalendar = useCallback(() => window.desk.getCalendar(), [])
  const mail = useIpcResult(readMail)
  const calendar = useIpcResult(readCalendar)

  const mailState =
    mail.status === 'loading'
      ? 'Checking…'
      : mail.status === 'error'
        ? 'Could not check mail right now.'
        : mail.data.status.state === 'error'
          ? `Mail could not be checked: ${mail.data.status.lastError || 'unknown error'}.`
          : mail.data.status.state === 'unconfigured'
            ? 'No mail folder is being read. Choose an export folder later in Settings.'
            : 'Reading a local export folder. This does not sign you in to Outlook.'
  const calendarState =
    calendar.status === 'loading'
      ? 'Checking…'
      : calendar.status === 'error'
        ? 'Could not check the calendar right now.'
        : calendar.data.connected
          ? 'Reading a local calendar file. This does not connect a calendar account.'
          : 'No calendar file is selected. You can choose one later in Settings.'

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-base font-semibold">Mail and calendar</h2>
        <p className="m-0 text-sm leading-relaxed text-[var(--text-2)]">
          Both are optional. If you try the sample desk, its examples do not connect your accounts.
        </p>
      </div>

      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        <Row title="Mail" state={mailState} />
        <Row title="Calendar" state={calendarState} />
      </ul>
      <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
        The optional Outlook flow saves full exports to your OneDrive. Nexuus reads the headers in
        your chosen folder.
      </p>

      <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-2 bg-[var(--surface)] pt-2">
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
