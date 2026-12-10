import { join } from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { launch } from './ask-helpers'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

/**
 * The digest's commitments are written to their store, so a finished or
 * dismissed commitment is still finished after a relaunch instead of coming
 * back as new. Driven through the packaged app's own UI and checked against the
 * profile's database.
 */

const openDesk = async (window: Page): Promise<void> => {
  const heading = window.getByRole('heading', { level: 1 })
  await expect(heading).toHaveText(/Arrival|Desk/)
  if ((await heading.textContent()) === 'Arrival') {
    await window.getByLabel('AI key').fill('sk-e2e-digest')
    await window.getByRole('button', { name: 'Enter the desk' }).click()
  }
  await expect(heading).toHaveText('Desk')
}

const openDigest = async (window: Page): Promise<void> => {
  await window
    .getByRole('navigation', { name: 'Desk navigation' })
    .getByRole('button', { name: 'Calendar' })
    .click()
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Calendar')
}

const add = async (window: Page, text: string): Promise<void> => {
  await window.getByLabel('Add a commitment').fill(text)
  await window.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(
    window.getByRole('region', { name: 'Digest' }).getByText(text, { exact: true }),
  ).toBeVisible()
}

const storedCommitments = (userDataDir: string): { text: string; status: string }[] => {
  const db = new Database(join(userDataDir, 'data', 'nexuus.db'), { readonly: true })
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'digest_commitments'").get() as
      | { value: string }
      | undefined
    if (row === undefined) return []
    return JSON.parse(row.value).commitments as { text: string; status: string }[]
  } finally {
    db.close()
  }
}

test('a commitment added, completed and dismissed in the digest survives a relaunch', async () => {
  const userDataDir = makeUserDataDir()
  const keep = 'Call Priya about the renewal'
  const done = 'Send the invoice'
  const dropped = 'Book the venue'

  try {
    const first = await launch(userDataDir)
    try {
      const window = await first.firstWindow()
      await openDesk(window)
      await openDigest(window)
      const digest = window.getByRole('region', { name: 'Digest' })
      await expect(digest).toBeVisible()

      await add(window, done)
      await add(window, dropped)
      await add(window, keep)
      await digest.getByRole('button', { name: `Complete ${done}` }).click()
      await expect(digest.getByText(done, { exact: true })).toHaveCount(0)
      await digest.getByRole('button', { name: `Dismiss ${dropped}` }).click()
      await expect(digest.getByText(dropped, { exact: true })).toHaveCount(0)
      await expect(digest.getByText(keep, { exact: true })).toBeVisible()
    } finally {
      await first.close()
    }

    expect(storedCommitments(userDataDir).map((row) => [row.text, row.status])).toEqual([
      [done, 'done'],
      [dropped, 'dismissed'],
      [keep, 'active'],
    ])

    const second = await launch(userDataDir)
    try {
      const window = await second.firstWindow()
      await openDesk(window)
      await openDigest(window)
      const digest = window.getByRole('region', { name: 'Digest' })
      await expect(digest.getByText(keep, { exact: true })).toBeVisible()
      // A terminal commitment never comes back as new after a relaunch.
      await expect(digest.getByText(done, { exact: true })).toHaveCount(0)
      await expect(digest.getByText(dropped, { exact: true })).toHaveCount(0)
    } finally {
      await second.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
