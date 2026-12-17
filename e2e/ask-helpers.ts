import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { _electron as electron } from '@playwright/test'
import Database from 'better-sqlite3'
import { packagedExecutablePath } from './packaged-executable'

export const APPROVE_ITEM = 'e2e-approve'
export const DISMISS_ITEM = 'e2e-dismiss'
export const APPROVE_TITLE = 'Approve this item'
export const DISMISS_TITLE = 'Dismiss this item'

/** One model request the stub answered; requestCount and requestBytes are measured on receipt. */
interface StubCall {
  readonly question: string
  /** Every message the app sent, so context assertions see the workbook delta. */
  readonly prompt: string
  readonly requestBytes: number
  /** The unmodified body the stub received, for byte-for-byte ledger comparisons. */
  readonly raw: string
}

/** The app now appends the previous question as data; a stub must pick on this ask alone. */
export const withoutCarriedEvidence = (content: string): string =>
  content.split('\n\nPrior completed task evidence')[0] ?? content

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

/** The one fenced block the action parser accepts, at the very end of the answer. */
export const actionFence = (itemId: string): string =>
  `\n\n\`\`\`nexuus-action\n${JSON.stringify({ action: 'inbox.mark_read', params: { itemId } })}\n\`\`\``
const sse = (value: unknown): string => `data: ${JSON.stringify(value)}\n\n`

/**
 * An OpenAI-compatible SSE stub. It streams a first fragment immediately and
 * holds the rest (plus the proposal fence) until `release()`, so the test can
 * observe the answer in its streaming state without racing a fixed delay. The
 * question in the request body selects which inbox item the proposal targets.
 */
export const startModelStub = async (options?: {
  readonly reply?: (prompt: string) => string | undefined
  readonly onRequest?: () => void
}) => {
  const calls: StubCall[] = []
  let requestCount = 0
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
    requestCount += 1
    void readBody(request).then((body) => {
      const parsed = JSON.parse(body) as { messages?: { content?: string }[]; stream?: boolean }
      const messages = parsed.messages ?? []
      const asked = messages[0]?.content ?? ''
      // Carried evidence is stripped for question matching; scripted replies see the whole ask,
      // because a tool round appends its result to the question and the reply must see it.
      const question = withoutCarriedEvidence(asked)
      options?.onRequest?.()
      calls.push({
        question,
        prompt: messages.map((message) => message.content ?? '').join('\n'),
        requestBytes: Buffer.byteLength(body, 'utf8'),
        raw: body,
      })
      const reply = options?.reply?.(asked)
      if (reply !== undefined && parsed.stream !== true) {
        // The one-shot client reads a whole OpenAI chat reply, not an SSE stream.
        // The envelope carries the usual OpenAI fields even though the app reads choices.
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(
          JSON.stringify({
            id: 'chatcmpl-stub',
            object: 'chat.completion',
            model: 'stub-model',
            choices: [
              { index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' },
            ],
            usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          }),
        )
      } else if (reply !== undefined) {
        response.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
        })
        response.write(sse({ choices: [{ index: 0, delta: { content: reply } }] }))
        response.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }))
        response.end('data: [DONE]\n\n')
      } else if (question.includes('E2E-APPROVE')) answer(response, APPROVE_ITEM)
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
    get requestCount() {
      return requestCount
    },
    release: releaseHeld,
    close: () =>
      new Promise<void>((resolve, reject) => {
        // Never leave a held response open: release it, then stop the server.
        releaseHeld()
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      }),
  }
}

/**
 * The only environment the packaged app needs: the platform variables
 * Electron/Chromium read to start (Windows system dirs and temp, the Linux X
 * display and keyring session), plus the NEXUUS_* seams this test sets. A
 * developer's other variables never reach the app under test.
 */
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
  // Distinguishes the desktop's active KWallet service on KDE 5 and 6.
  'KDE_SESSION_VERSION',
  'LANG',
  'LC_ALL',
] as const

const launchEnv = (): Record<string, string> => {
  const env: Record<string, string> = {}
  for (const key of APP_ENV_KEYS) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  return {
    ...env,
    // Never let a developer override redirect the database out of the profile.
    NEXUUS_DATA_DIR: '',
    // The native confirmation is the real dialog; this seam decides it in e2e.
    NEXUUS_E2E_AUTO_CONFIRM: '1',
  }
}

/** Launches the packaged app on one profile with the native-confirm e2e seam on. */
export const launch = (userDataDir: string) =>
  electron.launch({
    executablePath: packagedExecutablePath(),
    args: [`--user-data-dir=${userDataDir}`],
    env: launchEnv(),
  })

/** Writes the connection and the two unread inbox items into the profile's DB. */
export const seedProfile = (
  userDataDir: string,
  baseUrl: string,
  options: { backgroundAi?: boolean } = {},
): void => {
  const db = new Database(join(userDataDir, 'data', 'nexuus.db'))
  try {
    db.prepare('INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)').run(
      'llm_base',
      baseUrl,
      Date.now(),
    )
    if (options.backgroundAi !== undefined) {
      db.prepare('INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)').run(
        'local_profile_v1',
        JSON.stringify({ name: '', backgroundAi: options.backgroundAi }),
        Date.now(),
      )
    }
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
