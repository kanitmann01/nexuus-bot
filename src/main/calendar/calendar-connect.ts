import { resolve } from 'node:path'
import type { CalendarView } from '../../shared/calendar'
import { validateCalendarFile } from './calendar-file'
import { type CalendarDatabase, clearCalendarPath, setCalendarPath } from './calendar-store'
import { composeCalendarView } from './calendar-view'

/** What the Calendar place and its Settings card can ask main to do. */
export interface CalendarConnectApi {
  /** Opens the file dialog; a cancelled dialog leaves the connection unchanged. */
  pickFile: () => Promise<CalendarView>
  /** Forgets the chosen file and returns the not-connected view. */
  disconnect: () => Promise<CalendarView>
}

/**
 * The calendar connection: main owns the dialog and the path, and the renderer
 * only ever receives the composed view. A chosen file is validated by the same
 * reader the view uses before its path is stored, so a refused file persists
 * nothing; a cancelled dialog writes nothing at all.
 */
export const createCalendarConnectApi = ({
  database,
  pickFile,
  now = Date.now,
}: {
  database: CalendarDatabase
  pickFile: () => Promise<string | null>
  now?: () => number
}): CalendarConnectApi => {
  const view = (): Promise<CalendarView> => composeCalendarView({ database, now: now() })

  return {
    pickFile: async () => {
      const picked = await pickFile()
      if (picked === null) return view()
      // The renderer never names a path; main resolves what the dialog returned.
      const path = resolve(picked)
      await validateCalendarFile(path)
      setCalendarPath(database, path)
      return view()
    },
    disconnect: async () => {
      clearCalendarPath(database)
      return view()
    },
  }
}
