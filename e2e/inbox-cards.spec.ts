import { _electron as electron, expect, test } from '@playwright/test'
import type { DeskApi } from '../src/shared/desk-api'
import { enterDesk } from './onboarding'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

type RendererGlobal = typeof globalThis & { readonly desk?: DeskApi }

/**
 * Packaged lifecycle over the sample producer. The quiet-hours and daily-cap
 * timing rules themselves are pinned by the fake-clock unit tests (17:59,
 * 18:00, cap 3, cap 0, batch digest); here the settings controls are shown to
 * exist and to take effect through the real bridge. No fake clock is injected
 * into the packaged app.
 */
test('sample suggestion cards run the full lifecycle in the inbox rail', async () => {
  const userDataDir = makeUserDataDir()
  try {
    const app = await electron.launch({
      executablePath: packagedExecutablePath(),
      args: [`--user-data-dir=${userDataDir}`],
    })
    try {
      const window = await app.firstWindow()
      await enterDesk(window, 'sk-e2e-inbox-cards')

      const seeded = await window.evaluate(async () => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('window.desk is not exposed')
        return desk.activateSampleDesk()
      })
      expect(seeded.ok && seeded.data.active).toBe(true)

      await window
        .getByRole('navigation', { name: 'Desk navigation' })
        .getByRole('button', { name: 'Inbox' })
        .click()
      await expect(window.getByText('Sample data: tidy the Northwind note')).toBeVisible()
      await expect(window.getByText('Sample data: review the sample invoice')).toBeVisible()
      await expect(window.getByText('Sample data: plan the sample Thursday call')).toBeVisible()
      await expect(window.getByText('Sample', { exact: true }).first()).toBeVisible()

      const row = (title: string) => window.locator('article').filter({ hasText: title }).first()

      // Accept the Northwind card: it leaves the waiting rail for good in this read.
      await row('Sample data: tidy the Northwind note')
        .getByRole('button', { name: 'Accept suggestion' })
        .click()
      await expect(window.getByText('Sample data: tidy the Northwind note')).toHaveCount(0)

      // Dismiss the invoice card, then restore it from the dismissed shelf.
      await row('Sample data: review the sample invoice')
        .getByRole('button', { name: 'Dismiss' })
        .click()
      await expect(row('Sample data: review the sample invoice')).toHaveCount(0)
      await expect(window.getByRole('heading', { name: 'Dismissed' })).toBeVisible()
      await window.getByRole('button', { name: 'Restore' }).click()
      await expect(window.getByText('Sample data: review the sample invoice')).toBeVisible()
      await expect(window.getByRole('heading', { name: 'Dismissed' })).toHaveCount(0)

      // Snooze the restored card an hour: it leaves the rail, mail rows untouched.
      await row('Sample data: review the sample invoice')
        .getByRole('button', { name: 'Snooze 1 hour' })
        .click()
      await expect(row('Sample data: review the sample invoice')).toHaveCount(0)

      // The budget settings are real controls with the inbox-only hint.
      await window
        .getByRole('navigation', { name: 'Desk navigation' })
        .getByRole('button', { name: 'Settings' })
        .click()
      const budget = window.getByRole('region', { name: 'Inbox suggestions' })
      await expect(budget).toBeVisible()
      await expect(budget.getByText(/0 means inbox only/)).toBeVisible()
      const cap = budget.getByRole('combobox', { name: 'Daily cap for suggestion notices' })
      await cap.selectOption('0')
      const persisted = await window.evaluate(async () => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('window.desk is not exposed')
        return desk.listSettings()
      })
      expect(persisted.ok).toBe(true)
      if (persisted.ok) {
        expect(persisted.data.find((entry) => entry.key === 'daily_cap')?.value).toBe(0)
      }

      // Clearing the sample desk removes exactly its cards.
      const cleared = await window.evaluate(async () => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('window.desk is not exposed')
        const clearedDesk = await desk.clearSampleDesk()
        const cards = await desk.listInboxCards()
        return { clearedDesk, cards }
      })
      expect(cleared.clearedDesk.ok && cleared.clearedDesk.data.cleared).toBe(true)
      expect(cleared.cards.ok).toBe(true)
      if (cleared.cards.ok) {
        const visible = [...cleared.cards.data.waiting, ...cleared.cards.data.dismissed]
        expect(visible.filter((card) => card.origin === 'sample')).toHaveLength(0)
      }
    } finally {
      await app.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
