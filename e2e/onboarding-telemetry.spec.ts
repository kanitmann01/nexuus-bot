import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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

/** The few renderer globals the layout probe touches (the e2e tsconfig has no DOM lib). */
interface RendererGlobals {
  readonly document: {
    querySelector: (
      selector: string,
    ) => { readonly scrollWidth: number; readonly clientWidth: number } | null
    readonly documentElement: { readonly scrollWidth: number; readonly clientWidth: number }
  }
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
      const exportStatus = window.locator(
        'section[aria-label="Onboarding log export"] [role="status"]',
      )
      const cancelledPath = join(userDataDir, 'cancelled.json')
      await stubSaveDialog(app, { canceled: true })
      await exportButton.click()
      await expect(exportStatus).toHaveText('Export cancelled. Nothing was written.')
      expect(existsSync(cancelledPath)).toBe(false)

      // A real save names the destination and writes the document to disk. The
      // long unbreakable folder segment is the overflow proof: the status line,
      // the card and the main pane must not grow a horizontal scrollbar.
      const savedDir = join(userDataDir, 'a'.repeat(120))
      mkdirSync(savedDir, { recursive: true })
      const savedPath = join(savedDir, 'onboarding-events.json')
      await stubSaveDialog(app, { canceled: false, filePath: savedPath })
      await exportButton.click()
      await expect(exportStatus).toContainText(savedPath)
      const savedJson = readFileSync(savedPath, 'utf8')
      const payload = JSON.parse(savedJson) as {
        formatVersion: number
        events: ExportedEvent[]
      }
      expect(payload.formatVersion).toBe(1)
      const eventCount = payload.events.length
      await expect(exportStatus).toHaveText(
        `Saved ${eventCount} onboarding event${eventCount === 1 ? '' : 's'} to ${savedPath}.`,
      )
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

      for (const [width, height] of [
        [900, 600],
        [1600, 1000],
      ] as const) {
        await app.evaluate(
          ({ BrowserWindow }, size) => {
            BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height)
          },
          { width, height },
        )
        await window.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 50)))
        const widths = await window.evaluate(() => {
          const renderer = globalThis as unknown as RendererGlobals
          const main = renderer.document.querySelector('main')
          const card = renderer.document.querySelector(
            'section[aria-label="Onboarding log export"]',
          )
          return {
            mainScroll: main?.scrollWidth ?? 0,
            mainClient: main?.clientWidth ?? 0,
            cardScroll: card?.scrollWidth ?? 0,
            cardClient: card?.clientWidth ?? 0,
            docScroll: renderer.document.documentElement.scrollWidth,
            docClient: renderer.document.documentElement.clientWidth,
          }
        })
        expect(widths.mainScroll).toBeLessThanOrEqual(widths.mainClient + 1)
        expect(widths.cardScroll).toBeLessThanOrEqual(widths.cardClient + 1)
        expect(widths.docScroll).toBeLessThanOrEqual(widths.docClient + 1)
      }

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
