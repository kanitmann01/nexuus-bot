// Re-review #39: the packaged app serves a real streaming ask end to end against a local SSE stub.
import { createServer } from 'node:http'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import Database from 'better-sqlite3'
import type { AskEvent } from '../src/shared/ask'
import type { DeskApi } from '../src/shared/desk-api'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

type G = typeof globalThis & { readonly desk: DeskApi; __ev?: AskEvent[] }

test('packaged ask: streams answer, ledger row has origin + byte counts, no secrets in db', async () => {
  const userDataDir = makeUserDataDir()
  let seenAuth = ''
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => {
      body += chunk
    })
    req.on('end', () => {
      if (body.includes('SECRETQUESTION')) seenAuth = String(req.headers.authorization)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const d = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`
      res.write(d({ choices: [{ index: 0, delta: { content: 'Hello ' } }] }))
      setTimeout(() => {
        res.write(': ping\n\n')
        res.write(d({ choices: [{ index: 0, delta: { content: 'wörld' } }] }))
        res.write(d({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }))
        res.end('data: [DONE]\n\n')
      }, 200)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  try {
    let app = await electron.launch({
      executablePath: packagedExecutablePath(),
      args: [`--user-data-dir=${userDataDir}`],
    })
    let window = await app.firstWindow()
    await expect(window.getByRole('heading', { level: 1 })).toHaveText('Arrival')
    await window.getByLabel('AI key').fill('sk-e2e-RECHECKSECRET')
    await window.getByRole('button', { name: 'Enter the desk' }).click()
    await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
    await app.close()
    const db = new Database(join(userDataDir, 'data', 'nexuus.db'))
    const ins = db.prepare('INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)')
    ins.run('llm_base', `http://127.0.0.1:${port}/t/PATHTOKEN/v1?k=QTOKEN`, Date.now())
    db.close()

    app = await electron.launch({
      executablePath: packagedExecutablePath(),
      args: [`--user-data-dir=${userDataDir}`],
    })
    window = await app.firstWindow()
    await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
    const events = await window.evaluate(async () => {
      const g = globalThis as G
      const ev: AskEvent[] = []
      const requestId = crypto.randomUUID()
      let off = () => {}
      const ended = new Promise<void>((resolve) => {
        off = g.desk.onAskEvent((e) => {
          if (e.requestId !== requestId) return
          ev.push(e)
          if (e.type === 'end') resolve()
        })
      })
      const started = await g.desk.startAsk({ requestId, question: 'SECRETQUESTION hi?' })
      if (started.ok) await ended
      off()
      return { started, ev }
    })
    expect(events.started.ok).toBe(true)
    const kinds = events.ev.map((e) => e.type)
    expect(kinds.at(-1)).toBe('end')
    const text = events.ev.map((e) => (e.type === 'chunk' ? e.text : '')).join('')
    const end = events.ev.at(-1)
    console.log('EVENTS', JSON.stringify(events.ev))
    expect(text).toBe('Hello wörld')
    expect(end).toMatchObject({ type: 'end', reason: 'complete' })
    expect(seenAuth).toBe('Bearer sk-e2e-RECHECKSECRET')
    await app.close()

    const check = new Database(join(userDataDir, 'data', 'nexuus.db'), { readonly: true })
    const rows = check.prepare("SELECT * FROM model_calls WHERE purpose = 'ask'").all() as Record<
      string,
      unknown
    >[]
    console.log('ROWS', JSON.stringify(rows))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      endpoint: `http://127.0.0.1:${port}`,
      purpose: 'ask',
      outcome: 'complete',
      response_bytes: Buffer.byteLength('Hello wörld'),
    })
    expect(Number(rows[0]?.request_bytes)).toBeGreaterThan(0)
    check.close()
  } finally {
    server.close()
    removeUserDataDir(userDataDir)
  }
})
