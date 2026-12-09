// #41 review fix: the proposal fence is text protocol, never visible answer text.
// Pins: no streamed chunk contains the fence or its JSON, while the parser still
// receives the complete accumulated answer and publishes the proposal.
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
const BLOCK = '```nexuus-action\n{"action":"inbox.mark_read","params":{"itemId":"welcome"}}\n```\n'

class Sender extends EventEmitter {
  sent: { channel: string; payload: { type?: string; text?: string; params?: unknown } }[] = []
  send = vi.fn((channel: string, payload: never) => this.sent.push({ channel, payload }))
  isDestroyed = () => false
}

let tmp: string
let db: DatabaseHandle
let sender: Sender

const chunks = (): string[] =>
  sender.sent
    .filter((entry) => entry.channel === IPC_CHANNELS.askEvent && entry.payload.type === 'chunk')
    .map((entry) => entry.payload.text ?? '')
const proposals = () => sender.sent.filter((entry) => entry.channel === IPC_CHANNELS.actionProposed)

const run = async (parts: string[]): Promise<void> => {
  const provider = {
    chat: vi.fn(),
    stream: async function* () {
      for (const text of parts) yield { type: 'text', text }
      yield { type: 'complete' }
    },
  }
  const service = createAskService({ provider: provider as never, navigationTargets, database: db })
  await service.start({
    sender: sender as never,
    senderUrl: APP_URL,
    payload: { requestId: REQUEST_ID, question: 'q' },
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  tmp = mkdtempSync(join(tmpdir(), 'nexuus-strip-'))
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
  vi.useRealTimers()
})

describe('proposal block is not visible answer text', () => {
  it('strips a whole or partially streamed fence but still publishes the proposal', async () => {
    await run([`Here is what I found.\n${BLOCK}`])
    expect(chunks().join('')).toBe('Here is what I found.\n')
    for (const text of chunks()) {
      expect(text).not.toContain('nexuus-action')
      expect(text).not.toContain('"action"')
    }
    expect(proposals()[0]?.payload.params).toEqual({ itemId: 'welcome' })

    sender.sent = []
    await run([
      'Here ',
      'is what I found.\n``',
      '`nexuus-action\n{"action":"inbox.mark_read",',
      '"params":{"itemId":"welcome"}}\n```\n',
    ])
    expect(chunks().join('')).toBe('Here is what I found.\n')
    for (const text of chunks()) {
      expect(text).not.toContain('nexuus')
      expect(text).not.toContain('itemId')
    }
    expect(proposals()).toHaveLength(1)
  })

  it('keeps an inline block visible when the stream splits exactly at its opener', async () => {
    // pins: the opener is protocol only at a real line start, across chunk boundaries too
    const inline = `The marker ${BLOCK}`
    await run(['The marker ', BLOCK])
    expect(chunks().join('')).toBe(inline)
    expect(proposals()).toHaveLength(0)
  })

  it('leaves a quoted marker intact because only a line-start fence is protocol', async () => {
    // pins: mentioning the marker inline never truncates the visible answer
    const quoted = 'The marker ```nexuus-action is quoted here.\nNothing is proposed.'
    await run([quoted])
    expect(chunks().join('')).toBe(quoted)
    expect(proposals()).toHaveLength(0)
  })

  it('keeps a malformed line-start marker and surfaces a notice instead of truncating', async () => {
    // pins: an unparseable real marker is not silently dropped from the answer
    const malformed = 'Before.\n```nexuus-action\n{"action":'
    await run([malformed])
    const visible = chunks().join('')
    expect(visible).toContain(malformed)
    expect(visible).toContain('The action request could not be read')
    expect(proposals()).toHaveLength(0)
  })
})
