// @vitest-environment node
// RED tests for #41 "Approval card for proposed actions" - proposal lifecycle in the ask service.
// Contract source: issue #41's newest (settled pre-build review) comment, then spec-41-interfaces.md.
// The settled comment wins: proposals are session-only memory (no receipt migration), the proposal is
// published after the terminal `end`, approve/dismiss carry { proposalId, payloadHash }, and a fresh
// service instance knows no proposals.
//
// ASSUMED (the interface spec pins behaviour, not these names):
//   createAskService({ provider, navigationTargets, database, confirm })
//     confirm(proposal) -> Promise<boolean> is the injected native-confirmation seam.
//     approve({ sender, senderUrl, payload }): Promise<IpcResult<{proposalId,status}>>
//     dismiss({ sender, senderUrl, payload }): Promise<IpcResult<{proposalId,status}>>
//   IPC_CHANNELS.actionProposed === 'action:proposed'; the payload is the shared Proposal.
//   inbox-repository.markInboxItemRead(database, itemId) -> number (SQLite `.changes`, conditional on read=0).
// The service is cast only because the methods are the RED seam; the runtime calls are real.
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
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const textFor = (itemId: string) =>
  `Here is what I found.\n\`\`\`nexuus-action\n${JSON.stringify({ action: 'inbox.mark_read', params: { itemId } })}\n\`\`\`\n`
const PROPOSAL_TEXT = textFor('welcome')
const actionChannel = (IPC_CHANNELS as unknown as Record<string, string>).actionProposed

type Proposal = {
  proposalId: string
  requestId: string
  action: string
  params: { itemId: string }
  payloadHash: string
}
type Input = { sender: unknown; senderUrl: string | null; payload: unknown }
type Result =
  | { ok: true; data: { proposalId: string; status: string } }
  | { ok: false; error: { code: string } }
interface Service {
  start(input: Input): Promise<unknown>
  cancel(input: Input): unknown
  approve(input: Input): Promise<Result>
  dismiss(input: Input): Promise<Result>
}
type Options = {
  provider: unknown
  navigationTargets: typeof navigationTargets
  database: DatabaseHandle
  confirm: (proposal: Proposal) => Promise<boolean>
}
type InboxRepository = { markInboxItemRead(database: DatabaseHandle, itemId: string): number }

class Sender extends EventEmitter {
  sent: { channel: string; payload: Proposal & { type?: string; reason?: string } }[] = []
  send = vi.fn((channel: string, payload: never) => {
    this.sent.push({ channel, payload })
  })
  isDestroyed = () => false
}

let tmp: string
let db: DatabaseHandle
let sender: Sender
let confirm: ReturnType<typeof vi.fn<(proposal: Proposal) => Promise<boolean>>>
let service: Service

const create = createAskService as unknown as (options: Options) => Service
const approve = (payload: unknown) => service.approve({ sender, senderUrl: APP_URL, payload })
const dismiss = (payload: unknown) => service.dismiss({ sender, senderUrl: APP_URL, payload })
const proposals = (): Proposal[] =>
  actionChannel
    ? sender.sent.filter((entry) => entry.channel === actionChannel).map((entry) => entry.payload)
    : []
const ends = () =>
  sender.sent
    .filter((entry) => entry.channel === IPC_CHANNELS.askEvent && entry.payload.type === 'end')
    .map((entry) => entry.payload)

const build = (
  mode: 'complete' | 'error' | 'stall' = 'complete',
  confirmImpl: () => Promise<boolean> = async () => true,
  texts: string[] = [PROPOSAL_TEXT],
): Service => {
  let next = 0
  const provider = {
    chat: vi.fn(),
    stream: async function* () {
      const text = texts[next++] ?? texts.at(-1) ?? ''
      yield { type: 'text', text }
      if (mode === 'complete') yield { type: 'complete' }
      else if (mode === 'error')
        yield { type: 'error', error: { kind: 'network', message: 'down' } }
      else await new Promise(() => {})
    },
  }
  confirm = vi.fn(confirmImpl)
  service = create({ provider, navigationTargets, database: db, confirm })
  return service
}

const ask = (n: number) =>
  service.start({ sender, senderUrl: APP_URL, payload: { requestId: id(n), question: `q${n}` } })

const seed = (...ids: string[]): void => {
  db.orm
    .insert(inboxItems)
    .values(
      ids.map((itemId, index) => ({
        id: itemId,
        title: itemId,
        body: 'body',
        source: 'Nexuus',
        receivedAt: new Date(1_800_000_000_000 + index),
        read: false,
      })),
    )
    .run()
}
const readFlag = (itemId: string): number =>
  (db.sqlite.prepare('SELECT read FROM inbox_items WHERE id = ?').get(itemId) as { read: number })
    .read

const countUpdates = (): void => {
  db.sqlite.exec(`
    CREATE TABLE inbox_update_audit (n INTEGER NOT NULL);
    INSERT INTO inbox_update_audit VALUES (0);
    CREATE TRIGGER count_inbox_update AFTER UPDATE ON inbox_items
    BEGIN UPDATE inbox_update_audit SET n = n + 1; END;
  `)
}
const updates = (): number =>
  (db.sqlite.prepare('SELECT n FROM inbox_update_audit').get() as { n: number }).n

beforeEach(() => {
  vi.useFakeTimers()
  tmp = mkdtempSync(join(tmpdir(), 'nexuus-action-'))
  db = openDatabase(tmp)
  sender = new Sender()
})
afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
  vi.useRealTimers()
})

describe('proposal creation and lifetime', () => {
  it('publishes one proposal only after the terminal complete end and changes nothing', async () => {
    // pins: no proposal outlives an incomplete answer; arrival/render has no side effect
    seed('welcome')
    build()
    await ask(1)
    expect(actionChannel).toBe('action:proposed')
    const endIndex = sender.sent.findIndex(
      (entry) => entry.channel === IPC_CHANNELS.askEvent && entry.payload.type === 'end',
    )
    const proposalIndex = sender.sent.findIndex((entry) => entry.channel === actionChannel)
    expect(endIndex).toBeGreaterThanOrEqual(0)
    expect(proposalIndex).toBeGreaterThan(endIndex)
    const list = proposals()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({
      requestId: id(1),
      action: 'inbox.mark_read',
      params: { itemId: 'welcome' },
    })
    expect(list[0]?.proposalId).toMatch(UUID4)
    expect(list[0]?.payloadHash).toMatch(/^[0-9a-f]{64}$/)
    expect(readFlag('welcome')).toBe(0)
    expect(confirm).not.toHaveBeenCalled()
  })

  it.each([
    ['error', 'error'], // pins: a failed answer never yields an executable proposal
    ['cancelled', 'stall'], // pins: cancellation/truncation never yields an executable proposal
  ] as const)('publishes no proposal for an %s end', async (_name, mode) => {
    // pins: only a successful complete end can create a proposal
    seed('welcome')
    build(mode)
    const started = ask(1)
    if (mode === 'stall') {
      await vi.advanceTimersByTimeAsync(0)
      service.cancel({ sender, senderUrl: APP_URL, payload: { requestId: id(1) } })
    }
    await started
    expect(ends().at(-1)?.reason).toBe(mode === 'error' ? 'error' : 'cancelled')
    expect(proposals()).toEqual([])
    expect(readFlag('welcome')).toBe(0)
  })

  it('gives each ask a distinct proposal id and a replacement ask invalidates the older one', async () => {
    // pins: repeated identical model output is not a reusable grant
    seed('welcome', 'second')
    build('complete', async () => true, [textFor('welcome'), textFor('second')])
    await ask(1)
    await ask(2)
    const list = proposals()
    expect(list).toHaveLength(2)
    expect(new Set(list.map((entry) => entry.proposalId)).size).toBe(2)
    expect(list[1]?.params.itemId).toBe('second')
    const first = await approve({
      proposalId: list[0]?.proposalId,
      payloadHash: list[0]?.payloadHash,
    })
    expect(first.ok).toBe(false)
    if (!first.ok) expect(first.error.code).toBe('ACTION_UNAVAILABLE')
    expect(confirm).not.toHaveBeenCalled()
    expect(readFlag('welcome')).toBe(0)
    const second = await approve({
      proposalId: list[1]?.proposalId,
      payloadHash: list[1]?.payloadHash,
    })
    expect(second).toEqual({
      ok: true,
      data: { proposalId: list[1]?.proposalId, status: 'executed' },
    })
  })
})

describe('approval executes exactly once', () => {
  it('executes inbox.mark_read with .changes === 1 and refuses the replay without a dialog', async () => {
    // pins: double execution/replay is refused before a second dialog or UPDATE
    seed('welcome')
    countUpdates()
    build()
    await ask(1)
    const proposal = proposals()[0] as Proposal
    const result = await approve({
      proposalId: proposal.proposalId,
      payloadHash: proposal.payloadHash,
    })
    expect(result).toEqual({
      ok: true,
      data: { proposalId: proposal.proposalId, status: 'executed' },
    })
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({
      action: 'inbox.mark_read',
      params: { itemId: 'welcome' },
    })
    expect(readFlag('welcome')).toBe(1)
    expect(updates()).toBe(1)

    const replay = await approve({
      proposalId: proposal.proposalId,
      payloadHash: proposal.payloadHash,
    })
    expect(replay.ok).toBe(false)
    if (!replay.ok) expect(replay.error.code).toBe('ACTION_UNAVAILABLE')
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(updates()).toBe(1)
  })

  it('refuses a mutated payload hash before any dialog or UPDATE', async () => {
    // pins: a compromised renderer cannot execute a payload it changed
    seed('welcome')
    countUpdates()
    build()
    await ask(1)
    const proposal = proposals()[0] as Proposal
    const result = await approve({
      proposalId: proposal.proposalId,
      payloadHash: 'b'.repeat(64),
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('ACTION_UNAVAILABLE')
    expect(confirm).not.toHaveBeenCalled()
    expect(readFlag('welcome')).toBe(0)
    expect(updates()).toBe(0)
  })

  it('refuses an approve for a proposal id that was never issued', async () => {
    // pins: a forged/unknown id cannot open a dialog or touch the database
    seed('welcome')
    build()
    const result = await approve({ proposalId: id(99), payloadHash: 'a'.repeat(64) })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('ACTION_UNAVAILABLE')
    expect(confirm).not.toHaveBeenCalled()
    expect(readFlag('welcome')).toBe(0)
  })

  it('a fresh service instance knows no proposals (session-only memory)', async () => {
    // pins: restart does not restore pending state; a replayed approve is refused
    seed('welcome')
    build()
    await ask(1)
    const proposal = proposals()[0] as Proposal
    const freshConfirm = vi.fn(async () => true)
    const fresh = create({
      provider: { chat: vi.fn(), stream: async function* () {} } as unknown,
      navigationTargets,
      database: db,
      confirm: freshConfirm,
    })
    const result = await fresh.approve({
      sender,
      senderUrl: APP_URL,
      payload: { proposalId: proposal.proposalId, payloadHash: proposal.payloadHash },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('ACTION_UNAVAILABLE')
    expect(freshConfirm).not.toHaveBeenCalled()
    expect(readFlag('welcome')).toBe(0)
  })
})

describe('dismissal, refusal and stale targets', () => {
  it('dismiss resolves the proposal, calls nothing, and a later approve is unavailable', async () => {
    // pins: dismiss is not an execution path and cannot be replayed into one
    seed('welcome')
    countUpdates()
    build()
    await ask(1)
    const proposal = proposals()[0] as Proposal
    const result = await dismiss({
      proposalId: proposal.proposalId,
      payloadHash: proposal.payloadHash,
    })
    expect(result).toEqual({
      ok: true,
      data: { proposalId: proposal.proposalId, status: 'dismissed' },
    })
    expect(confirm).not.toHaveBeenCalled()
    expect(readFlag('welcome')).toBe(0)
    expect(updates()).toBe(0)
    const later = await approve({
      proposalId: proposal.proposalId,
      payloadHash: proposal.payloadHash,
    })
    expect(later.ok).toBe(false)
    if (!later.ok) expect(later.error.code).toBe('ACTION_UNAVAILABLE')
    expect(confirm).not.toHaveBeenCalled()
  })

  it('a refusing confirm leaves the item unread, reports cancelled and invalidates the id', async () => {
    // pins: a native "no" is a successful cancellation, never a silent execution
    seed('welcome')
    countUpdates()
    build('complete', async () => false)
    await ask(1)
    const proposal = proposals()[0] as Proposal
    const result = await approve({
      proposalId: proposal.proposalId,
      payloadHash: proposal.payloadHash,
    })
    expect(result).toEqual({
      ok: true,
      data: { proposalId: proposal.proposalId, status: 'cancelled' },
    })
    expect(readFlag('welcome')).toBe(0)
    expect(updates()).toBe(0)
    const again = await approve({
      proposalId: proposal.proposalId,
      payloadHash: proposal.payloadHash,
    })
    expect(again.ok).toBe(false)
    if (!again.ok) expect(again.error.code).toBe('ACTION_UNAVAILABLE')
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('an already-read target yields 0 changes -> ACTION_UNAVAILABLE, never a silent success', async () => {
    // pins: the conditional UPDATE is the execution gate
    seed('welcome')
    build()
    await ask(1)
    const proposal = proposals()[0] as Proposal
    db.sqlite.prepare('UPDATE inbox_items SET read = 1 WHERE id = ?').run('welcome')
    const result = await approve({
      proposalId: proposal.proposalId,
      payloadHash: proposal.payloadHash,
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('ACTION_UNAVAILABLE')
    expect(readFlag('welcome')).toBe(1)
  })
})

describe('conditional update repository (real SQLite)', () => {
  const repositoryPath = '../database/inbox-repository'
  const repository = async (): Promise<InboxRepository> =>
    (await import(/* @vite-ignore */ repositoryPath)) as InboxRepository

  it('returns 1 for an unread row and 0 for the already-read row', async () => {
    // pins: only the read=0 conditional update can report an execution
    seed('welcome')
    const repo = await repository()
    expect(typeof repo.markInboxItemRead).toBe('function')
    expect(repo.markInboxItemRead(db, 'welcome')).toBe(1)
    expect(repo.markInboxItemRead(db, 'welcome')).toBe(0)
  })

  it('a RAISE(ABORT) trigger rolls the update back and leaves the row unread', async () => {
    // pins: a failed conditional update commits no partial effect
    seed('welcome')
    db.sqlite.exec(`
      CREATE TRIGGER refuse_mark_read BEFORE UPDATE ON inbox_items
      BEGIN SELECT RAISE(ABORT, 'injected rollback'); END;
    `)
    const repo = await repository()
    expect(typeof repo.markInboxItemRead).toBe('function')
    expect(() => repo.markInboxItemRead(db, 'welcome')).toThrow()
    expect(readFlag('welcome')).toBe(0)
  })
})
