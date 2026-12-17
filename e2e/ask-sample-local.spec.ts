import { expect, test } from '@playwright/test'
import { launch, seedProfile, startModelStub } from './ask-helpers'
import { enterDesk, passLocalProfileGate } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

test('sample Ask stays local and a fresh Ask works after Clear samples', async () => {
  const profile = makeUserDataDir()
  const stub = await startModelStub({ reply: () => 'Fixture answer.' })
  try {
    const first = await launch(profile)
    try {
      await enterDesk(await first.firstWindow(), 'sk-e2e-samples')
    } finally {
      await first.close()
    }
    seedProfile(profile, stub.url)
    const app = await launch(profile)
    try {
      const window = await app.firstWindow()
      await passLocalProfileGate(window)
      const question = window.getByLabel('Ask a question')
      const ask = window.getByRole('button', { name: 'Ask', exact: true })
      await window.getByRole('button', { name: 'Try sample data' }).click()
      const clear = window.getByRole('button', { name: 'Clear samples' })
      await expect(clear).toBeVisible()
      await question.fill('Sample-fixture question marker')
      await ask.click()
      await expect(window.getByText(/Ask paused to keep sample data local/)).toBeVisible()
      expect(
        stub.calls.some(({ prompt }) => prompt.includes('Sample-fixture question marker')),
      ).toBe(false)
      await clear.click()
      await expect(clear).toHaveCount(0)
      await question.fill('Fresh-fixture question marker')
      await ask.click()
      await expect(window.getByText('Fixture answer.', { exact: true }).last()).toBeVisible()
      expect(
        stub.calls.filter(({ prompt }) => prompt.includes('Fresh-fixture question marker')),
      ).toHaveLength(1)
      expect(
        stub.calls.filter(({ prompt }) => prompt.includes('Fresh-fixture question marker'))[0]
          ?.prompt,
      ).not.toMatch(/Sample-fixture question marker|sample-inbox-/)
    } finally {
      await app.close()
    }
  } finally {
    await stub.close()
    removeUserDataDir(profile)
  }
})
