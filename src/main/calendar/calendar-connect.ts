import { resolve } from 'node:path'
import type { CalendarView } from '../../shared/calendar'
import type { CalendarPickFileData } from '../../shared/ipc-contract'
import { validateCalendarFile } from './calendar-file'
import {
  type CalendarDatabase,
  clearCalendarPath,
  getCalendarPath,
  setCalendarPath,
} from './calendar-store'
import { composeCalendarView } from './calendar-view'

/** What the Calendar place and its Settings card can ask main to do. */
export interface CalendarConnectApi {
  /**
   * Opens the file dialog. `changed` is false for a cancelled dialog, so the
   * renderer never presents a cancel as a completed connection.
   */
  pickFile: () => Promise<CalendarPickFileData>
  /** Forgets the chosen file and returns the not-connected view. */
  disconnect: () => Promise<CalendarView>
}

/**
 * The calendar connection: main owns the dialog and the path, and the renderer
 * only ever receives the composed view. A chosen file is validated by the same
 * reader the view uses before its path is stored, so a refused file persists
 * nothing; a cancelled dialog writes nothing at all. If the post-write read
 * fails, the previous connection is restored rather than left half-changed.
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
      // A cancel changes nothing and reads nothing: the old file may be gone.
      if (picked === null) return { changed: false }
      // The renderer never names a path; main resolves what the dialog returned.
      const path = resolve(picked)
      await validateCalendarFile(path)
      const previous = getCalendarPath(database)
      setCalendarPath(database, path)
      try {
        return { changed: true, view: await view() }
      } catch (error) {
        // The file vanished between validation and the read: keep the old choice.
        if (previous === null) clearCalendarPath(database)
        else setCalendarPath(database, previous)
        throw error
      }
    },
    disconnect: async () => {
      clearCalendarPath(database)
      return view()
    },
  }
}
