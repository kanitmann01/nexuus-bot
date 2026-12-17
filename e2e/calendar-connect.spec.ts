// Issue 255, proven in the packaged app: the Calendar place can choose an
// iCalendar file through the real native dialog code path, a file that is not a
// calendar is refused with its typed code and persists nothing, the choice
// survives a relaunch, and a calendar deleted later degrades visibly.
//
// What is real: the packaged Electron app, the disposable profile, the native
// open dialog call site (answered by overriding dialog.showOpenDialog in the
// main process, the same way e2e/mail.spec.ts overrides the shell), the real
// calendar validation and reader, the calendar_meta store, the IPC handlers and
// the renderer.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type ElectronApplication, expect, type Page, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { launch, type RendererGlobal } from './brief-fixtures'
import { enterDesk } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

/** An iCalendar timestamp: UTC, seconds precision, no punctuation. */
const icsTimestamp = (at: number): string =>
  new Date(at)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z')

const calendarFile = (summary: string, startsAt: number): string =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Nexuus E2E//Calendar connect//EN',
    'BEGIN:VEVENT',
    `UID:calendar-connect-${startsAt}`,
    `DTSTAMP:${icsTimestamp(Date.now())}`,
    `DTSTART:${icsTimestamp(startsAt)}`,
    `DTEND:${icsTimestamp(startsAt + 60 * 60 * 1000)}`,
    `SUMMARY:${summary}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n')

/** Answers the next native open dialog from main with `filePath`. */
const answerCalendarDialog = (app: ElectronApplication, filePath: string): Promise<void> =>
  app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, filePath)

const openCalendarPlace = async (window: Page): Promise<void> => {
  await window
    .getByRole('navigation', { name: 'Desk navigation' })
    .getByRole('button', { name: 'Calendar' })
    .click()
}

test('calendar connect: choose, refuse, persist across relaunch and recover after deletion', async () => {
  const userDataDir = makeUserDataDir()
  const calendarPath = join(userDataDir, 'work-calendar.ics')
  const junkPath = join(userDataDir, 'not-a-calendar.ics')
  const summary = 'Calendar connect review'
  const startsAt = Date.now() + 2 * 60 * 60 * 1000
  let app: ElectronApplication | undefined
  try {
    mkdirSync(join(userDataDir, 'data'), { recursive: true })
    writeFileSync(calendarPath, calendarFile(summary, startsAt))
    writeFileSync(junkPath, 'this is not a calendar')

    app = await launch(userDataDir)
    let window = await app.firstWindow()
    await enterDesk(window)
    await openCalendarPlace(window)
    await expect(window.getByText('No calendar connected')).toBeVisible()
    await expect(window.getByRole('button', { name: 'Choose calendar file' })).toBeVisible()

    // --- Refusal: a file that is not a calendar keeps the place unconnected.
    await answerCalendarDialog(app, junkPath)
    await window.getByRole('button', { name: 'Choose calendar file' }).click()
    const refusal = window.getByRole('alert')
    await expect(refusal).toHaveAttribute('data-error-code', 'CALENDAR_FILE_INVALID')
    await expect(refusal).toContainText('not an iCalendar file')
    await expect(window.getByText('No calendar connected')).toBeVisible()

    // Nothing was persisted: the profile's own database has no calendar_path row.
    await app.close()
    app = undefined
    const db = new Database(join(userDataDir, 'data', 'nexuus.db'), { readonly: true })
    try {
      expect(
        db.prepare("SELECT value FROM calendar_meta WHERE key = 'calendar_path'").get(),
      ).toBeUndefined()
    } finally {
      db.close()
    }

    // --- Connect: a real .ics shows its upcoming event.
    app = await launch(userDataDir)
    window = await app.firstWindow()
    await enterDesk(window)
    await openCalendarPlace(window)
    await answerCalendarDialog(app, calendarPath)
    await window.getByRole('button', { name: 'Choose calendar file' }).click()
    await expect(window.getByText('Showing 1 upcoming event from work-calendar.ics.')).toBeVisible()
    await expect(window.getByRole('heading', { name: summary })).toBeVisible()

    const displayName = await window.evaluate(async () => {
      const result = await (globalThis as RendererGlobal).desk?.getCalendar()
      return result?.ok ? result.data.path : null
    })
    expect(displayName).toBe('work-calendar.ics')

    // --- Settings: the card names the connected file and offers replace and disconnect.
    await window
      .getByRole('navigation', { name: 'Desk navigation' })
      .getByRole('button', { name: 'Settings' })
      .click()
    const card = window.getByRole('region', { name: 'Calendar' })
    await expect(card.getByText('Connected to work-calendar.ics.')).toBeVisible()
    await expect(card.getByRole('button', { name: 'Replace file' })).toBeVisible()
    await expect(card.getByRole('button', { name: 'Disconnect' })).toBeVisible()

    // --- Persistence: the choice survives a relaunch.
    await app.close()
    app = await launch(userDataDir)
    window = await app.firstWindow()
    await enterDesk(window)
    await openCalendarPlace(window)
    await expect(window.getByRole('heading', { name: summary })).toBeVisible()

    // --- Deleted later: the place degrades visibly and the combined view says unavailable.
    rmSync(calendarPath)
    await window.reload()
    await openCalendarPlace(window)
    const missing = window.getByRole('alert')
    await expect(missing).toHaveAttribute('data-error-code', 'CALENDAR_UNAVAILABLE')
    await expect(missing).toContainText('The calendar file was not found.')
    await expect(window.getByRole('button', { name: 'Choose calendar file' })).toBeVisible()
    await expect(window.getByRole('button', { name: 'Disconnect' })).toBeVisible()

    await window
      .getByRole('navigation', { name: 'Desk navigation' })
      .getByRole('button', { name: 'Desk' })
      .click()
    const combined = window.getByRole('region', { name: 'Combined view' })
    await expect(
      combined.getByRole('list', { name: 'Sources' }).locator('li[data-source="calendar"]'),
    ).toHaveAttribute('data-source-status', 'unavailable')

    // --- Recovery: choosing a fresh file from the error branch brings the events back.
    const recoveredPath = join(userDataDir, 'recovered-calendar.ics')
    const recoveredSummary = 'Recovered calendar event'
    writeFileSync(recoveredPath, calendarFile(recoveredSummary, startsAt))
    await openCalendarPlace(window)
    await answerCalendarDialog(app, recoveredPath)
    await window.getByRole('button', { name: 'Choose calendar file' }).click()
    await expect(
      window.getByText('Showing 1 upcoming event from recovered-calendar.ics.'),
    ).toBeVisible()
    await expect(window.getByRole('heading', { name: recoveredSummary })).toBeVisible()
  } finally {
    try {
      await app?.close()
    } catch {
      // The app is already closed.
    }
    removeUserDataDir(userDataDir)
  }
})

// Issue 271, proven in the packaged app: a calendar flow JSON file picked in
// the Calendar place shows its events under Today with attendees, text
// conflict marking for overlapping timed meetings, and deterministic Prep.
// A malformed flow file is refused with the typed code and persists nothing.
test('calendar flow file: connect, refuse malformed, show today with conflicts and prep', async () => {
  const userDataDir = makeUserDataDir()
  const flowPath = join(userDataDir, 'calendar_sync.json')
  const badFlowPath = join(userDataDir, 'broken_sync.json')
  const hour = 60 * 60 * 1000
  const start = Date.now() + 2 * hour
  const iso = (at: number): string => new Date(at).toISOString()
  let app: ElectronApplication | undefined
  try {
    mkdirSync(join(userDataDir, 'data'), { recursive: true })
    writeFileSync(badFlowPath, '{this is not json')
    writeFileSync(
      flowPath,
      JSON.stringify({
        generatedAt: iso(Date.now()),
        events: [
          {
            id: 'flow-alpha',
            subject: 'Flow planning',
            start: iso(start),
            end: iso(start + hour),
            location: 'Room 1',
            attendees: ['Ada Lovelace', 'Alan Turing'],
          },
          {
            id: 'flow-beta',
            subject: 'Flow overlap',
            start: iso(start + hour / 2),
            end: iso(start + hour + hour / 2),
            attendees: 6,
          },
        ],
      }),
    )

    app = await launch(userDataDir)
    const window = await app.firstWindow()
    await enterDesk(window)
    await openCalendarPlace(window)
    await expect(window.getByText('No calendar connected')).toBeVisible()

    // --- Refusal: malformed JSON keeps the place unconnected.
    await answerCalendarDialog(app, badFlowPath)
    await window.getByRole('button', { name: 'Choose calendar file' }).click()
    const refusal = window.getByRole('alert')
    await expect(refusal).toHaveAttribute('data-error-code', 'CALENDAR_FILE_INVALID')
    await expect(refusal).toContainText('not a calendar flow file')
    await expect(window.getByText('No calendar connected')).toBeVisible()

    // --- Connect: the flow file shows under Today with conflicts and Prep.
    await answerCalendarDialog(app, flowPath)
    await window.getByRole('button', { name: 'Choose calendar file' }).click()
    await expect(
      window.getByText('Showing 2 upcoming events from calendar_sync.json.'),
    ).toBeVisible()
    await expect(window.getByRole('heading', { name: 'Today' })).toBeVisible()
    await expect(window.getByRole('heading', { name: 'Flow planning' })).toBeVisible()
    await expect(window.getByRole('heading', { name: 'Flow overlap' })).toBeVisible()
    await expect(window.getByText('2 attendees: Ada Lovelace, Alan Turing')).toBeVisible()
    await expect(window.getByText('6 attendees')).toBeVisible()
    await expect(window.getByText('Conflicts with another meeting')).toHaveCount(2)
    await expect(window.getByText('Confirm with Ada Lovelace')).toBeVisible()
    await expect(window.getByText('Confirm with Alan Turing')).toBeVisible()
  } finally {
    try {
      await app?.close()
    } catch {
      // The app is already closed.
    }
    removeUserDataDir(userDataDir)
  }
})
