// @vitest-environment node
// AC6 through the real approval path: only a committed transaction writes a
// receipt, and the receipt - not the read flag or memory - refuses a replay.
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '../../shared/ipc-channels'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { inboxItems } from '../database/schema'
import { createAskService } from './ask-service'

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
const navigationTargets = { appFileUrl: APP_URL, devServerUrl: undefined }
const REQUEST_ID = '00000000-0000-4000-8000-000000000001'
const TEXT = `Here is what I found.\n\`\`\`nexuus-action\n{"action":"inbox.mark_read","params":{"itemId":"welcome"}}\n\`\`\`\n`

type Proposal = { proposalId: string; payloadHash: string }
type Result = { ok: boolean; error?: { code: string }; data?: { status: string } }

class Sender extends EventEmitter {
  sent: { channel: string; payload: Proposal }[] = []
  send = vi.fn((channel: string, payload: never) => this.sent.push({ channel, payload }))
  isDestroyed = () => false
}

let tmp: string
let db: DatabaseHandle
let sender: Sender
let confirm: ReturnType<typeof vi.fn<() => Promise<boolean>>>
let service: ReturnType<typeof createAskService>

const receipts = (): number =>
  (db.sqlite.prepare('SELECT count(*) AS n FROM action_receipts').get() as { n: number }).n
const readFlag = (): number =>
  (db.sqlite.prepare("SELECT read FROM inbox_items WHERE id = 'welcome'").get() as { read: number })
    .read
const proposal = (): Proposal =>
  sender.sent.find((entry) => entry.channel === IPC_CHANNELS.actionProposed)?.payload as Proposal
const approve = (): Promise<Result> =>
  service.approve({
    sender: sender as never,
    senderUrl: APP_URL,
    payload: { proposalId: proposal().proposalId, payloadHash: proposal().payloadHash },
  }) as Promise<Result>

const ask = async (): Promise<void> => {
  const provider = {
    chat: vi.fn(),
    stream: async function* () {
      yield { type: 'text', text: TEXT }
      yield { type: 'complete' }
    },
  }
  confirm = vi.fn(async () => true)
  service = createAskService({
    provider: provider as never,
    navigationTargets,
    database: db,
    confirm,
  })
  await service.start({
    sender: sender as never,
    senderUrl: APP_URL,
    payload: { requestId: REQUEST_ID, question: 'q' },
  })
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'nexuus-approve-receipt-'))
  db = openDatabase(tmp)
  db.orm
    .insert(inboxItems)
    .values({
      id: 'welcome',
      title: 'Welcome',
      body: 'body',
      source: 'Nexuus',
      receivedAt: new Date(1_800_000_000_000),
      read: false,
    })
    .run()
  sender = new Sender()
})
afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

describe('AC6 receipt through approve()', () => {
  it('writes one receipt when the approved transaction commits', async () => {
    // pins: executed means the receipt and the read flag committed together
    await ask()
    expect(await approve()).toMatchObject({ ok: true, data: { status: 'executed' } })
    expect(receipts()).toBe(1)
    expect(readFlag()).toBe(1)
  })

  it('writes no receipt when the conditional update changes zero rows', async () => {
    // pins: a stale/already-read target is refused without leaving a receipt
    await ask()
    db.sqlite.prepare('UPDATE inbox_items SET read = 1 WHERE id = ?').run('welcome')
    const result = await approve()
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('ACTION_UNAVAILABLE')
    expect(receipts()).toBe(0)
    expect(readFlag()).toBe(1)
  })

  it('writes no receipt when the database fails after the receipt insert', async () => {
    // pins: an unexpected failure is INTERNAL and rolls the receipt back
    db.sqlite.exec(`
      CREATE TRIGGER refuse_mark_read BEFORE UPDATE ON inbox_items
      BEGIN SELECT RAISE(ABORT, 'injected failure'); END;
    `)
    await ask()
    const result = await approve()
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('INTERNAL')
    expect(receipts()).toBe(0)
    expect(readFlag()).toBe(0)
  })
})
