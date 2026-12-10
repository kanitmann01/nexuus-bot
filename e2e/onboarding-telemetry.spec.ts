import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type ElectronApplication, expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { launch } from './brief-fixtures'
import { enterDesk } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const EXPORT_PROPERTY_KEYS = ['result', 'reason', 'code', 'count', 'outcome']
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

interface ExportedEvent {
  readonly schemaVersion: number
  readonly ts: number
  readonly sessionId: string
  readonly eventName: string
  readonly stepId: string
  readonly properties: Record<string, unknown>
}

/** The local log, read from the profile's database (the export itself is exercised below). */
const readEventNames = (userDataDir: string): string[] => {
  const file = join(userDataDir, 'data', 'nexuus.db')
  if (!existsSync(file)) return []
  const db = new Database(file, { readonly: true })
  try {
    const rows = db.prepare('SELECT event_name FROM onboarding_events ORDER BY ts, id').all() as {
      event_name: string
    }[]
    return rows.map((row) => row.event_name)
  } catch {
    return []
  } finally {
    db.close()
  }
}

/** Replace the native save dialog in the running main process for one outcome. */
const stubSaveDialog = (
  app: ElectronApplication,
  result: { canceled: boolean; filePath?: string },
): Promise<void> =>
  app.evaluate(async ({ dialog }, value) => {
    dialog.showSaveDialog = (async () => value) as typeof dialog.showSaveDialog
  }, result)

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('a clean profile records the funnel locally and exports real saved, cancelled and failed outcomes with zero external calls', async ({}, testInfo) => {
  const userDataDir = makeUserDataDir()

  try {
    const app = await launch(userDataDir)
    try {
      // Watch the default session before any window loads, so the egress check
      // covers the whole run. CSP blocks renderer egress before this hook and
      // main-process Node fetch never reaches it (same control as brief-window).
      await app.evaluate(({ session }) => {
        const seen: string[] = []
        ;(globalThis as { __requests?: string[] }).__requests = seen
        session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
          seen.push(details.url)
          callback({})
        })
      })

      const window = await app.firstWindow()
      // Reload once so the hook above sees a full renderer load (it was
      // installed after the first one); the arrival gate is not completed yet.
      await window.reload()
      await enterDesk(window)
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      await expect(window.locator('[data-brief-state]')).toBeVisible()

      // The brief loads after the desk paints; wait until activation is recorded.
      await expect
        .poll(() => readEventNames(userDataDir))
        .toEqual(
          expect.arrayContaining([
            'arrival_viewed',
            'arrival_completed',
            'data_validation_result',
            'first_brief_rendered',
            'onboarding_activated',
          ]),
        )

      await window
        .getByRole('navigation', { name: 'Desk navigation' })
        .getByRole('button', { name: 'Settings' })
        .click()
      const exportButton = window.getByRole('button', { name: 'Export onboarding log' })
      await expect(exportButton).toBeVisible()

      // Cancelling the native dialog is a cancel in the UI, never a success.
      const cancelledPath = join(userDataDir, 'cancelled.json')
      await stubSaveDialog(app, { canceled: true })
      await exportButton.click()
      await expect(window.getByText('Export cancelled. Nothing was written.')).toBeVisible()
      expect(existsSync(cancelledPath)).toBe(false)

      // A real save names the destination and writes the document to disk.
      const savedPath = join(userDataDir, 'onboarding-events.json')
      await stubSaveDialog(app, { canceled: false, filePath: savedPath })
      await exportButton.click()
      await expect(window.getByText(`Saved to ${savedPath}.`)).toBeVisible()
      const savedJson = readFileSync(savedPath, 'utf8')
      const payload = JSON.parse(savedJson) as {
        formatVersion: number
        events: ExportedEvent[]
      }
      expect(payload.formatVersion).toBe(1)
      expect(payload.events.map((event) => event.eventName)).toEqual(
        expect.arrayContaining(['arrival_viewed', 'onboarding_activated']),
      )
      for (const event of payload.events) {
        expect(event.schemaVersion).toBe(1)
        expect(event.sessionId).toMatch(SESSION_ID)
        for (const key of Object.keys(event.properties)) {
          expect(EXPORT_PROPERTY_KEYS).toContain(key)
        }
      }
      // No prompt, answer, file name or path, secret or email is in the document.
      expect(savedJson).not.toMatch(/@/)
      expect(savedJson).not.toMatch(/[A-Za-z]:[\\/]/)
      expect(savedJson).not.toMatch(/sk-/)
      expect(savedJson).not.toContain(userDataDir)
      expect(savedJson).not.toContain('What changed')

      // A write that cannot happen is an error, not a saved message.
      await stubSaveDialog(app, {
        canceled: false,
        filePath: join(userDataDir, 'missing-folder', 'onboarding-events.json'),
      })
      await exportButton.click()
      const alert = window.getByRole('alert')
      await expect(alert).toHaveText('The onboarding log could not be saved.')
      await expect(alert).toHaveAttribute('data-error-code', 'INTERNAL')

      const requests = await app.evaluate(
        () => (globalThis as { __requests?: string[] }).__requests ?? [],
      )
      expect(requests.length).toBeGreaterThan(0)
      expect(requests.filter((url) => /^https?:/.test(url))).toEqual([])

      const evidencePath = testInfo.outputPath('onboarding-export.json')
      writeFileSync(evidencePath, savedJson)
      await testInfo.attach('onboarding-export.json', {
        path: evidencePath,
        contentType: 'application/json',
      })
    } finally {
      await app.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
