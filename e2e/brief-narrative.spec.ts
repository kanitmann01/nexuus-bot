import { createServer } from 'node:http'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import { briefRoot, launch } from './brief-fixtures'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const NARRATIVE = 'The March rent changed; check the invoice first.'

test('a configured brief renders and is ledgered before the stub answers', async () => {
  const userDataDir = makeUserDataDir()
  const databasePath = join(userDataDir, 'data', 'nexuus.db')
  let during: unknown[] = []
  const server = createServer((request, response) => {
    request.resume()
    request.on('end', () => {
      const db = new Database(databasePath, { readonly: true })
      try {
        during = db.prepare('SELECT purpose, outcome FROM model_calls').all()
      } finally {
        db.close()
      }
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ choices: [{ message: { content: NARRATIVE } }] }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  try {
    const first = await launch(userDataDir)
    const firstWindow = await first.firstWindow()
    await firstWindow.getByLabel('AI key').fill('sk-e2e-brief-success')
    await firstWindow.getByRole('button', { name: 'Enter the desk' }).click()
    await expect(firstWindow.getByRole('heading', { level: 1 })).toHaveText('Desk')
    await first.close()
    const db = new Database(databasePath)
    db.prepare('INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)').run(
      'llm_base',
      `http://127.0.0.1:${port}/v1`,
      Date.now(),
    )
    db.close()

    const second = await launch(userDataDir)
    try {
      const window = await second.firstWindow()
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
      await expect(briefRoot(window)).toContainText(NARRATIVE)
      expect(during).toEqual([{ purpose: 'brief', outcome: 'in_progress' }])
    } finally {
      await second.close()
    }

    const after = new Database(databasePath)
    expect(after.prepare('SELECT purpose, outcome FROM model_calls').all()).toEqual([
      { purpose: 'brief', outcome: 'complete' },
    ])
    after.close()
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    removeUserDataDir(userDataDir)
  }
})
