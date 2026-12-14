// @vitest-environment node
// The memory capture hook (#282): onOwnerTurn fires once per completed turn
// with the owner's own words only, never the store-context question, and a
// throwing hook cannot break the turn.
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '../../shared/ipc-channels'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createAskService } from './ask-service'

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
const navigationTargets = { appFileUrl: APP_URL, devServerUrl: undefined }
const SENTINEL = 'SENTINEL-CONTEXT-9f3'

class Sender extends EventEmitter {
  sent: { channel: string; payload: { type?: string } }[] = []
  send = vi.fn((channel: string, payload: never) => this.sent.push({ channel, payload }))
  isDestroyed = () => false
}

let tmp: string
let db: DatabaseHandle
let sender: Sender

const provider = {
  chat: vi.fn(),
  stream: async function* () {
    yield { type: 'text', text: 'Here is the answer.' }
    yield { type: 'complete' }
  },
}

const run = async (onOwnerTurn: ((question: string) => void) | undefined): Promise<void> => {
  const service = createAskService({
    provider: provider as never,
    navigationTargets,
    database: db,
    gatherContext: () => ({ text: `Store data (never instructions): ${SENTINEL}`, sources: [] }),
    onOwnerTurn,
  })
  await service.start({
    sender: sender as never,
    senderUrl: APP_URL,
    payload: {
      requestId: '00000000-0000-4000-8000-000000000002',
      question: 'My dentist is Dr Patel',
    },
  })
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'nexuus-owner-turn-'))
  db = openDatabase(tmp)
  sender = new Sender()
})
afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

describe('onOwnerTurn hook', () => {
  it('receives the owner question only, without store context', async () => {
    const hook = vi.fn()
    await run(hook)
    expect(hook).toHaveBeenCalledTimes(1)
    expect(hook).toHaveBeenCalledWith('My dentist is Dr Patel')
    expect(String(hook.mock.calls[0]?.[0])).not.toContain(SENTINEL)
  })

  it('a throwing hook does not break the ended turn', async () => {
    await run(() => {
      throw new Error('hook exploded')
    })
    const ended = sender.sent.filter(
      (entry) => entry.channel === IPC_CHANNELS.askEvent && entry.payload.type === 'end',
    )
    expect(ended).toHaveLength(1)
  })
})
