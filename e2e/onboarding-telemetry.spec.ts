import { writeFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import type { DeskApi } from '../src/shared/desk-api'
import { launch } from './brief-fixtures'
import { enterDesk } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

type RendererGlobal = typeof globalThis & { readonly desk?: DeskApi }

interface ExportedEvent {
  readonly schemaVersion: number
  readonly ts: number
  readonly sessionId: string
  readonly eventName: string
  readonly stepId: string
  readonly properties: Record<string, unknown>
}

const EXPORT_PROPERTY_KEYS = ['result', 'reason', 'code', 'count', 'outcome']

const readExport = (window: Page) =>
  window.evaluate(async () => {
    const desk = (globalThis as RendererGlobal).desk
    if (!desk) throw new Error('window.desk is not exposed by the preload script')
    const result = await desk.exportOnboardingLog()
    if (!result.ok) throw new Error(`onboarding:export failed: ${result.error.code}`)
    return result.data as { json: string; count: number }
  })

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('a clean profile records the funnel locally and exports it with zero external calls', async ({}, testInfo) => {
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

      // The brief loads after the desk paints; wait until activation is in the log.
      await expect
        .poll(async () => {
          const exported = JSON.parse((await readExport(window)).json) as {
            events: ExportedEvent[]
          }
          return exported.events.map((event) => event.eventName)
        })
        .toEqual(
          expect.arrayContaining([
            'arrival_viewed',
            'arrival_completed',
            'data_validation_result',
            'first_brief_rendered',
            'onboarding_activated',
          ]),
        )

      const exported = await readExport(window)
      const payload = JSON.parse(exported.json) as {
        formatVersion: number
        events: ExportedEvent[]
      }
      expect(payload.formatVersion).toBe(1)
      expect(exported.count).toBe(payload.events.length)
      for (const event of payload.events) {
        expect(event.schemaVersion).toBe(1)
        expect(event.sessionId).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        )
        for (const key of Object.keys(event.properties)) {
          expect(EXPORT_PROPERTY_KEYS).toContain(key)
        }
      }
      // The export carries no prompt, answer, file name or path, secret or email.
      expect(exported.json).not.toMatch(/@/)
      expect(exported.json).not.toMatch(/[A-Za-z]:[\\/]/)
      expect(exported.json).not.toMatch(/sk-/)
      expect(exported.json).not.toContain(userDataDir)
      expect(exported.json).not.toContain('What changed')

      // Settings offers the same log as one action.
      await window
        .getByRole('navigation', { name: 'Desk navigation' })
        .getByRole('button', { name: 'Settings' })
        .click()
      await expect(window.getByRole('button', { name: 'Export onboarding log' })).toBeVisible()

      const requests = await app.evaluate(
        () => (globalThis as { __requests?: string[] }).__requests ?? [],
      )
      expect(requests.length).toBeGreaterThan(0)
      expect(requests.filter((url) => /^https?:/.test(url))).toEqual([])

      const evidencePath = testInfo.outputPath('onboarding-export.json')
      writeFileSync(evidencePath, `${exported.json}\n`)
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
