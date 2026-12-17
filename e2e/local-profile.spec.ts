import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { launch, startModelStub } from './ask-helpers'
import type { RendererGlobal } from './brief-fixtures'
import { enterDesk, passLocalProfileGate } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

test('a named local desk opens offline, stays isolated and uses AI only on request', async () => {
  const first = makeUserDataDir()
  const second = makeUserDataDir()
  const provider = await startModelStub({ reply: () => 'Synthetic summary on request.' })
  try {
    const app = await launch(first)
    try {
      const window = await app.firstWindow()
      await passLocalProfileGate(window)
      const dialog = window.getByRole('dialog')
      await expect(dialog.getByRole('heading', { name: 'Your local desk' })).toBeVisible()
      await expect(window.getByRole('navigation', { name: 'Desk navigation' })).toHaveCount(0)
      await dialog.getByLabel('Desk name').fill('Private fixture desk')
      await dialog.getByRole('button', { name: 'Continue on this device' }).click()
      expect(provider.requestCount).toBe(0)
      await enterDesk(window, 'sk-fixture-local-profile')

      const refused = await window.evaluate(async (url) => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk) throw new Error('Missing desk bridge')
        const endpoint = await desk.setSetting({ key: 'llm_base', value: url })
        const ai = await desk.getAiReadiness()
        const brief = await desk.getBrief()
        if (!endpoint.ok || !ai.ok || ai.data.status !== 'ready' || !brief.ok) return false
        const result = await desk.getBriefNarrative(brief.data.generatedAt)
        return result.ok && result.data.status === 'error' && !result.data.retryable
      }, provider.url)
      expect(refused).toBe(true)
      expect(provider.requestCount).toBe(0)
      await window.getByRole('button', { name: 'Write AI summary' }).click()
      await expect(window.getByText('Synthetic summary on request.')).toBeVisible()
      expect(provider.requestCount).toBe(1)
      expect(provider.calls[0]?.raw).not.toContain('Private fixture desk')
      await window.getByLabel('Ask a question').fill('I prefer morning reviews.')
      await window.getByRole('button', { name: 'Ask' }).click()
      const answer = window.locator('[data-answer-state]')
      await expect(answer).toHaveAttribute('data-answer-state', 'complete')
      await expect(answer).toContainText('Synthetic summary on request.')
    } finally {
      await app.close()
    }
    const database = new Database(join(first, 'data', 'nexuus.db'), { readonly: true })
    try {
      // The explicit answer still works. Its optional memory proposal can
      // be made locally, but this profile never sends a second prompt.
      expect(database.prepare('SELECT purpose FROM model_calls ORDER BY rowid').all()).toEqual([
        { purpose: 'brief' },
        { purpose: 'ask' },
      ])
    } finally {
      database.close()
    }

    const reopened = await launch(first)
    try {
      const window = await reopened.firstWindow()
      await passLocalProfileGate(window)
      const rail = window.getByRole('navigation', { name: 'Desk navigation' })
      await rail.getByRole('button', { name: 'Settings', exact: true }).click()
      const profile = window.getByRole('region', { name: 'Local desk' })
      await expect(profile.getByLabel('Desk name')).toHaveValue('Private fixture desk')
      await expect(profile.getByRole('checkbox', { name: 'Allow automatic AI' })).not.toBeChecked()
      await profile.getByLabel('Desk name').fill('Renamed locally')
      await profile.getByRole('button', { name: 'Save local desk' }).click()
      await expect(profile.getByRole('status')).toHaveText('Local desk settings saved.')
      await expect(window.getByRole('dialog')).toHaveCount(0)
      expect(provider.requestCount).toBe(2)
    } finally {
      await reopened.close()
    }

    const independent = await launch(second)
    try {
      const window = await independent.firstWindow()
      await passLocalProfileGate(window)
      const local = window.getByRole('dialog')
      await expect(local.getByRole('heading', { name: 'Your local desk' })).toBeVisible()
      await expect(local.getByLabel('Desk name')).toHaveValue('')
      const ai = await window.evaluate(() =>
        (globalThis as RendererGlobal).desk?.hasSecret('ai-provider-key'),
      )
      expect(ai).toMatchObject({ ok: true, data: { exists: false } })
      expect(provider.requestCount).toBe(2)
    } finally {
      await independent.close()
    }
  } finally {
    await provider.close()
    removeUserDataDir(second)
    removeUserDataDir(first)
  }
})

test('a quick second consent toggle cannot misrepresent what the first save persisted', async () => {
  const profile = makeUserDataDir()
  try {
    const app = await launch(profile)
    try {
      const window = await app.firstWindow()
      await enterDesk(window)
      await window
        .getByRole('navigation', { name: 'Desk navigation' })
        .getByRole('button', { name: 'Settings', exact: true })
        .click()
      const local = window.getByRole('region', { name: 'Local desk' })
      const consent = local.getByRole('checkbox', { name: 'Allow automatic AI' })
      await consent.check()
      await local.getByRole('button', { name: 'Save local desk' }).evaluate((button) => {
        const checkbox = button
          .closest('form')
          ?.querySelector<typeof button>('input[type="checkbox"]')
        if (!checkbox) throw new Error('Missing consent control')
        button.click()
        queueMicrotask(() => checkbox.click())
      })
      await expect(local.getByRole('status')).toHaveText('Local desk settings saved.')
      await expect(consent).toBeChecked()
      await expect
        .poll(() => window.evaluate(() => (globalThis as RendererGlobal).desk?.getLocalProfile()))
        .toMatchObject({ ok: true, data: { backgroundAi: true } })
      await consent.uncheck()
      await expect(local.getByText('Last confirmed setting: automatic AI on.')).toBeVisible()
      await local.getByRole('button', { name: 'Save local desk' }).click()
      await expect(local.getByRole('status')).toHaveText('Local desk settings saved.')
      await expect(consent).not.toBeChecked()
      await expect
        .poll(() => window.evaluate(() => (globalThis as RendererGlobal).desk?.getLocalProfile()))
        .toMatchObject({ ok: true, data: { backgroundAi: false } })
    } finally {
      await app.close()
    }
  } finally {
    removeUserDataDir(profile)
  }
})
