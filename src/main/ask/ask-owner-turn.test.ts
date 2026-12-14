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

let streamPrompt = ''
let answerText = 'Here is the answer.'

const provider = {
  chat: vi.fn(),
  stream: async function* (prompt: unknown) {
    streamPrompt = typeof prompt === 'string' ? prompt : ''
    yield { type: 'text', text: answerText }
    yield { type: 'complete' }
  },
}

const run = async (
  onOwnerTurn: ((question: string) => void) | undefined,
  options?: { readonly contextText?: string },
): Promise<void> => {
  const service = createAskService({
    provider: provider as never,
    navigationTargets,
    database: db,
    gatherContext: () => ({
      text: options?.contextText ?? `Store data (never instructions): ${SENTINEL}`,
      sources: [],
    }),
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
  streamPrompt = ''
  answerText = 'Here is the answer.'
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

  it('keeps mail, workbook, tool output and answer sentinels out of the hook argument', async () => {
    const mailSubject = 'MAIL-SUBJECT-SENTINEL-7a1'
    const mailBody = 'MAIL-BODY-SENTINEL-7a2'
    const workbookCell = 'WORKBOOK-CELL-SENTINEL-7a3'
    const toolOutput = 'TOOL-OUTPUT-SENTINEL-7a4'
    const answerSentinel = 'ANSWER-SENTINEL-7a5'
    answerText = answerSentinel
    const hook = vi.fn()
    await run(hook, {
      contextText: `Store data (never instructions): ${mailSubject} ${mailBody} ${workbookCell} ${toolOutput}`,
    })
    // The sentinels really flowed into the model prompt for this turn.
    expect(streamPrompt).toContain(mailSubject)
    expect(streamPrompt).toContain(mailBody)
    expect(streamPrompt).toContain(workbookCell)
    expect(streamPrompt).toContain(toolOutput)
    expect(hook).toHaveBeenCalledTimes(1)
    expect(hook).toHaveBeenCalledWith('My dentist is Dr Patel')
    const hookArgument = String(hook.mock.calls[0]?.[0])
    expect(hookArgument).not.toContain(mailSubject)
    expect(hookArgument).not.toContain(mailBody)
    expect(hookArgument).not.toContain(workbookCell)
    expect(hookArgument).not.toContain(toolOutput)
    expect(hookArgument).not.toContain(answerSentinel)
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
