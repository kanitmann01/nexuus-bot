import { type JSX, useCallback, useEffect, useState } from 'react'
import type { CalendarView } from '../../shared/calendar'
import type { IpcError } from '../../shared/ipc-contract'
import { CalendarConnectControls, type CalendarConnectionState } from './calendar-connect'
import { calendarFileName } from './calendar-view'
import { notifyReadinessChanged } from './readiness-refresh'

const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'

const bridgeError: IpcError = { code: 'INTERNAL', message: 'The main process did not respond.' }

/**
 * The Calendar card in Settings: the connected file by name, the same connect
 * controls as the Calendar place, and the typed refusal when a chosen file is
 * not a calendar. A load failure and an action failure are kept apart, so a
 * refused replacement never makes the still-connected calendar look unreadable.
 * A real change also tells the header pill to re-read.
 */
export function CalendarSettings(): JSX.Element {
  const [calendar, setCalendar] = useState<CalendarView | null>(null)
  const [loadError, setLoadError] = useState<IpcError | null>(null)
  const [actionError, setActionError] = useState<IpcError | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    try {
      const result = await window.desk.getCalendar()
      if (result.ok) {
        setCalendar(result.data)
        setLoadError(null)
      } else {
        setLoadError(result.error)
      }
    } catch {
      setLoadError(bridgeError)
    } finally {
      setLoaded(true)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const pick = async (): Promise<void> => {
    setBusy(true)
    setActionError(null)
    setNotice('')
    try {
      const result = await window.desk.pickCalendarFile()
      if (!result.ok) {
        setActionError(result.error)
        return
      }
      // A cancelled dialog changed nothing: no success notice, no readiness re-read.
      if (!result.data.changed) {
        setNotice('Nothing changed.')
        return
      }
      setNotice('Calendar file connected.')
      notifyReadinessChanged()
      await load()
    } catch {
      setActionError(bridgeError)
    } finally {
      setBusy(false)
    }
  }

  const disconnect = async (): Promise<void> => {
    setBusy(true)
    setActionError(null)
    setNotice('')
    try {
      const result = await window.desk.disconnectCalendar()
      if (!result.ok) {
        setActionError(result.error)
        return
      }
      setNotice('Calendar disconnected.')
      notifyReadinessChanged()
      await load()
    } catch {
      setActionError(bridgeError)
    } finally {
      setBusy(false)
    }
  }

  const name =
    calendar?.connected && calendar.path !== null ? calendarFileName(calendar.path) : null
  const state: CalendarConnectionState =
    calendar?.connected && calendar.path !== null
      ? 'connected'
      : loadError !== null
        ? 'unreadable'
        : 'disconnected'
  // A refused replacement wins over a stale load error, and a failed load still
  // shows its reason and code rather than only the generic status line.
  const shownError = actionError ?? loadError

  return (
    <section className={CARD} aria-label="Calendar">
      <h2 className="mt-0 mb-2 text-base font-semibold">Calendar</h2>

      <p className="mt-0 mb-0 text-sm leading-[1.6] text-[var(--text-2)]" role="status">
        {!loaded
          ? 'Reading the calendar…'
          : loadError !== null
            ? 'The calendar could not be read.'
            : name !== null
              ? `Connected to ${name}.`
              : 'No calendar file is connected.'}
      </p>

      {loaded ? (
        <div className="mt-4 flex flex-wrap gap-2">
          <CalendarConnectControls
            state={state}
            busy={busy}
            onPick={() => {
              void pick()
            }}
            onDisconnect={() => {
              void disconnect()
            }}
          />
        </div>
      ) : null}

      {shownError ? (
        <p
          role="alert"
          data-error-code={shownError.code}
          className="mt-3 mb-0 text-sm text-[var(--bad)]"
        >
          {shownError.message}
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
