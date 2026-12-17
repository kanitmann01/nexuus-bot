import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { saveDigest } from '../src/main/database/digest-repository'
import { launch, seedProfile, startModelStub } from './ask-helpers'
import type { RendererGlobal } from './brief-fixtures'
import { enterDesk, passLocalProfileGate } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

test('switching workbooks cannot send sample data, even through a legacy digest after clear', async () => {
  const profile = makeUserDataDir()
  const folder = join(profile, 'ordinary-workbook')
  mkdirSync(folder)
  const stub = await startModelStub({ reply: () => 'Local test summary.' })
  try {
    const app = await launch(profile)
    try {
      const page = await app.firstWindow()
      await passLocalProfileGate(page)
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      const localDesk = dialog.getByRole('heading', { name: 'Your local desk' })
      if (await localDesk.isVisible()) {
        await dialog.getByRole('button', { name: 'Continue on this device' }).click()
      }
      await dialog.getByRole('button', { name: 'Use the sample desk' }).click()
      seedProfile(profile, stub.url, { backgroundAi: true })
      await enterDesk(page, 'sk-synthetic-sample-boundary')
      // A sample desk never starts an automatic summary; the boundary is proved
      // by the explicit narrative call below, not by an initial UI banner.
      // Let the start-up pass settle before replacing its digest under test.
      await page.waitForFunction(async () => {
        const status = await (globalThis as RendererGlobal).desk?.getLoopStatus()
        return (
          status?.ok &&
          !status.data.running &&
          (!status.data.enabled || status.data.lastRunTs !== null)
        )
      })
      const mixed = await page.evaluate(async (folder) => {
        const desk = (globalThis as RendererGlobal).desk
        if (!desk || !(await desk.setDataSource(folder)).ok) throw new Error('Folder not selected')
        const brief = await desk.getBrief()
        if (!brief.ok) throw new Error('Missing mixed brief')
        await desk.getKeyCommitment('refresh')
        const summary = await desk.getBriefNarrative(brief.data.generatedAt)
        return { summary, cleared: await desk.clearSampleDesk() }
      }, folder)
      expect(mixed.summary).toMatchObject({ ok: true, data: { cause: 'sample', call: null } })
      expect(mixed.cleared).toMatchObject({ ok: true, data: { cleared: true } })
      expect(stub.requestCount).toBe(0)

      // A previous version could save a meeting from the sample calendar in a
      // mixed desk's digest. Read it locally; clearing the flag cannot vouch for it.
      const marker = 'LEGACY-DIGEST-WITHOUT-PROVENANCE'
      const db = new Database(join(profile, 'data', 'nexuus.db'), { fileMustExist: true })
      try {
        saveDigest(db, { day: '2026-03-04', writtenAt: Date.now(), text: marker })
      } finally {
        db.close()
      }
      const live = await page.evaluate(async () => {
        const desk = (globalThis as RendererGlobal).desk
        const brief = await desk?.getBrief()
        if (!desk || !brief?.ok) throw new Error('Missing post-clear brief')
        return {
          digest: brief.data.digest?.text,
          summary: await desk.getBriefNarrative(brief.data.generatedAt),
        }
      })
      expect(live.digest).toBe(marker)
      expect(live.summary).toMatchObject({ ok: true, data: { status: 'ok' } })
      expect(stub.requestCount).toBe(1)
      expect(stub.calls[0]?.prompt).not.toContain(marker)
      expect(stub.calls[0]?.prompt).not.toContain('ordinary-workbook')
      expect(stub.calls[0]?.prompt).toContain('Approve this item')
    } finally {
      await app.close()
    }
  } finally {
    await stub.close()
    removeUserDataDir(profile)
  }
})
