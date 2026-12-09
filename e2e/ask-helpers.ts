import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { _electron as electron } from '@playwright/test'
import Database from 'better-sqlite3'
import { packagedExecutablePath } from './packaged-executable'

export const APPROVE_ITEM = 'e2e-approve'
export const DISMISS_ITEM = 'e2e-dismiss'
export const APPROVE_TITLE = 'Approve this item'
export const DISMISS_TITLE = 'Dismiss this item'

interface StubCall {
  readonly question: string
  readonly prompt: string
  readonly requestBytes: number
}

const readBody = (request: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => {
      body += chunk
    })
    request.on('end', () => resolve(body))
    request.on('error', reject)
  })

const actionFence = (itemId: string): string =>
  `\n\n\`\`\`nexuus-action\n${JSON.stringify({ action: 'inbox.mark_read', params: { itemId } })}\n\`\`\``
const sse = (value: unknown): string => `data: ${JSON.stringify(value)}\n\n`

/** OpenAI-compatible stub: held response allows deterministic streaming assertions. */
export const startModelStub = async () => {
  const calls: StubCall[] = []
  let releaseHeld = (): void => {}
  const held = new Promise<void>((resolve) => {
    releaseHeld = resolve
  })
  const answer = (res: ServerResponse, itemId: string): void => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    res.write(sse({ choices: [{ index: 0, delta: { content: 'Looking at ' } }] }))
    void held.then(() => {
      if (res.destroyed) return
      res.write(sse({ choices: [{ index: 0, delta: { content: 'your desk now.' } }] }))
      res.write(sse({ choices: [{ index: 0, delta: { content: actionFence(itemId) } }] }))
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }))
      res.end('data: [DONE]\n\n')
    })
  }
  const server = createServer((request, response) => {
    void readBody(request).then((body) => {
      const parsed = JSON.parse(body) as { messages?: { content?: string }[] }
      const messages = parsed.messages ?? []
      const question = messages[0]?.content ?? ''
      calls.push({
        question,
        prompt: messages.map((message) => message.content ?? '').join('\n'),
        requestBytes: Buffer.byteLength(body, 'utf8'),
      })
      if (question.includes('E2E-APPROVE')) answer(response, APPROVE_ITEM)
      else if (question.includes('E2E-DISMISS')) answer(response, DISMISS_ITEM)
      else {
        response.writeHead(400)
        response.end()
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  return {
    url: `http://127.0.0.1:${port}/v1`,
    calls,
    release: releaseHeld,
    close: () =>
      new Promise<void>((resolve, reject) => {
        releaseHeld()
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      }),
  }
}

const APP_ENV_KEYS = [
  'SYSTEMROOT',
  'WINDIR',
  'TEMP',
  'TMP',
  'PATH',
  'HOME',
  'USERPROFILE',
  'DISPLAY',
  'XAUTHORITY',
  'DBUS_SESSION_BUS_ADDRESS',
  'XDG_RUNTIME_DIR',
  'XDG_CURRENT_DESKTOP',
  'LANG',
  'LC_ALL',
] as const

const launchEnv = (): Record<string, string> => {
  const env: Record<string, string> = {}
  for (const key of APP_ENV_KEYS) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  return { ...env, NEXUUS_DATA_DIR: '', NEXUUS_E2E_AUTO_CONFIRM: '1' }
}

export const launch = (userDataDir: string) =>
  electron.launch({
    executablePath: packagedExecutablePath(),
    args: [`--user-data-dir=${userDataDir}`],
    env: launchEnv(),
  })

/** Writes the connection and two unread inbox items to an initialized profile. */
export const seedProfile = (userDataDir: string, baseUrl: string): void => {
  const db = new Database(join(userDataDir, 'data', 'nexuus.db'))
  try {
    db.prepare('INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)').run(
      'llm_base',
      baseUrl,
      Date.now(),
    )
    const insert = db.prepare(
      'INSERT OR REPLACE INTO inbox_items (id, title, body, source, received_at, read) VALUES (?, ?, ?, ?, ?, 0)',
    )
    insert.run(
      APPROVE_ITEM,
      APPROVE_TITLE,
      'Mark this item read when the test approves it.',
      'E2E',
      Date.now(),
    )
    insert.run(
      DISMISS_ITEM,
      DISMISS_TITLE,
      'Leave this item unread when the test dismisses it.',
      'E2E',
      Date.now() - 1000,
    )
  } finally {
    db.close()
  }
}
