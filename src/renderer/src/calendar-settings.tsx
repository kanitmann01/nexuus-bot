import { type JSX, useCallback, useEffect, useState } from 'react'
import type { CalendarView } from '../../shared/calendar'
import type { IpcError, IpcResult } from '../../shared/ipc-contract'
import { CalendarConnectControls, type CalendarConnectionState } from './calendar-connect'
import { calendarFileName } from './calendar-view'
import { notifyReadinessChanged } from './readiness-refresh'

const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'

const bridgeError: IpcError = { code: 'INTERNAL', message: 'The main process did not respond.' }

/**
 * The Calendar card in Settings: the connected file by name, the same connect
 * controls as the Calendar place, and the typed refusal when a chosen file is
 * not a calendar. A change here also tells the header pill to re-read.
 */
export function CalendarSettings(): JSX.Element {
  const [calendar, setCalendar] = useState<CalendarView | null>(null)
  const [error, setError] = useState<IpcError | null>(null)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    try {
      const result = await window.desk.getCalendar()
      if (result.ok) {
        setCalendar(result.data)
        setError(null)
      } else {
        setError(result.error)
      }
    } catch {
      setError(bridgeError)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const run = async (
    operation: () => Promise<IpcResult<CalendarView>>,
    success: string,
  ): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice('')
    try {
      const result = await operation()
      if (!result.ok) {
        setError(result.error)
        return
      }
      setNotice(success)
      notifyReadinessChanged()
      await load()
    } catch {
      setError(bridgeError)
    } finally {
      setBusy(false)
    }
  }

  const name =
    calendar?.connected && calendar.path !== null ? calendarFileName(calendar.path) : null
  const state: CalendarConnectionState =
    error !== null ? 'unreadable' : name !== null ? 'connected' : 'disconnected'

  return (
    <section className={CARD} aria-label="Calendar">
      <h2 className="mt-0 mb-2 text-base font-semibold">Calendar</h2>

      <p className="mt-0 mb-0 text-sm leading-[1.6] text-[var(--text-2)]" role="status">
        {error !== null
          ? 'The calendar could not be read.'
          : name !== null
            ? `Connected to ${name}.`
            : 'No calendar file is connected.'}
      </p>

      <div className="mt-4 flex flex-wrap gap-2">
        <CalendarConnectControls
          state={state}
          busy={busy}
          onPick={() => {
            void run(() => window.desk.pickCalendarFile(), 'Calendar file connected.')
          }}
          onDisconnect={() => {
            void run(() => window.desk.disconnectCalendar(), 'Calendar disconnected.')
          }}
        />
      </div>

      {error ? (
        <p
          role="alert"
          data-error-code={error.code}
          className="mt-3 mb-0 text-sm text-[var(--bad)]"
        >
          {error.message}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="mt-3 mb-0 text-sm text-[var(--text-2)]">
          {notice}
        </p>
      ) : null}
    </section>
  )
}
