// @vitest-environment node
// #75 reworked to the North Star: commitments are the agent's tools and its
// proposals, not a manual to-do form. The agent lists them, proposes a new one
// or a change, and Kanit's accept/dismiss decision both applies the change and
// feeds the learning ledger.
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addCommitment,
  listCommitments,
  setCommitmentStatus,
} from '../commitment/commitments-store'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { inboxItems } from '../database/schema'
import { createMemoryGate } from '../memory/memory-gate'
import { createModelCallLedger } from '../model/model-call-ledger'
import { createAskService } from './ask-service'

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
const navigationTargets = { appFileUrl: APP_URL, devServerUrl: undefined }
const rowId = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const COMMITMENT = '00000000-0000-4000-8000-000000000001'
const NOW = 1_772_611_200_000

type Proposal = {
  proposalId: string
  requestId: string
  action: string
  params: Record<string, string>
  payloadHash: string
}
type Result =
  | { ok: true; data: { proposalId: string; status: string } }
  | { ok: false; error: { code: string } }

class Sender extends EventEmitter {
  sent: { channel: string; payload: unknown }[] = []
  send = vi.fn((channel: string, payload: unknown) => {
    this.sent.push({ channel, payload })
  })
  isDestroyed = () => false
}

const tool = (body: object): string => `\n\`\`\`nexuus-tool\n${JSON.stringify(body)}\n\`\`\`\n`

let dir: string
let db: DatabaseHandle
let sender: Sender
let prompts: string[]

const build = (texts: string[], failLast = false) => {
  let next = 0
  const provider = {
    chat: vi.fn(),
    stream: async function* (question: string) {
      prompts.push(question)
      const round = next++
      const text = texts[round] ?? 'Nothing else.'
      yield { type: 'text' as const, text }
      if (failLast && round === texts.length - 1) {
        yield { type: 'error' as const, error: { kind: 'network' as const, message: 'down' } }
        return
      }
      yield { type: 'complete' as const }
    },
  }
  return createAskService({
    provider,
    navigationTargets,
    database: db,
    memory: createMemoryGate({ database: db, ledger: createModelCallLedger(db) }),
    confirm: async () => true,
  })
}

const ask = (service: ReturnType<typeof build>, question = 'what is on me?') =>
  service.start({
    sender: sender as never,
    senderUrl: APP_URL,
    payload: { requestId: randomUUID(), question },
  })

const proposals = (): Proposal[] =>
  sender.sent
    .filter((entry) => entry.channel === 'action:proposed')
    .map((entry) => entry.payload as Proposal)

const approve = (service: ReturnType<typeof build>, proposal: Proposal): Promise<Result> =>
  service.approve({
    sender: sender as never,
    senderUrl: APP_URL,
    payload: { proposalId: proposal.proposalId, payloadHash: proposal.payloadHash },
  }) as Promise<Result>

const dismiss = (service: ReturnType<typeof build>, proposal: Proposal): Result =>
  service.dismiss({
    sender: sender as never,
    senderUrl: APP_URL,
    payload: { proposalId: proposal.proposalId, payloadHash: proposal.payloadHash },
  }) as Result

const open = (): string[] => {
  const listed = listCommitments(db)
  if (!listed.ok) throw new Error(listed.error.code)
  return listed.data.map((row) => `${row.text}:${row.status}`)
}

const decisions = (): { kind: string; action: string }[] =>
  db.sqlite.prepare('SELECT kind, action FROM feedback_events ORDER BY created_at').all() as {
    kind: string
    action: string
  }[]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'nexuus-ask-commitment-'))
  db = openDatabase(dir)
  sender = new Sender()
  prompts = []
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('commitments as agent tools', () => {
  it('proposes a new commitment and creates it only after Kanit approves', async () => {
    const service = build([
      tool({ tool: 'commitment-propose', proposal: { action: 'add', text: 'Send the invoice' } }),
      'Proposed it.',
    ])
    await ask(service, 'remember to send the invoice')

    const [proposal] = proposals()
    expect(proposal).toMatchObject({
      action: 'commitment.add',
      params: { text: 'Send the invoice' },
    })
    // A proposal is never the change itself.
    expect(open()).toEqual([])

    expect(await approve(service, proposal as Proposal)).toEqual({
      ok: true,
      data: { proposalId: proposal?.proposalId, status: 'executed' },
    })
    expect(open()).toEqual(['Send the invoice:active'])
    expect(decisions()).toEqual([{ kind: 'accepted', action: 'commitment.add' }])
  })

  it('finishes a commitment on approval and records the acceptance', async () => {
    addCommitment(db, { text: 'Book the venue', id: COMMITMENT, now: NOW })
    const service = build([
      tool({
        tool: 'commitment-propose',
        proposal: { action: 'complete', id: COMMITMENT },
      }),
      'Proposed it.',
    ])
    await ask(service, 'the venue is booked')
    const [proposal] = proposals()
    expect(proposal).toMatchObject({ action: 'commitment.complete' })
    await approve(service, proposal as Proposal)
    expect(open()).toEqual(['Book the venue:done'])
    expect(decisions()).toEqual([{ kind: 'accepted', action: 'commitment.complete' }])
  })

  it('leaves a commitment untouched when Kanit dismisses the proposal, and learns that too', async () => {
    addCommitment(db, { text: 'Book the venue', id: COMMITMENT, now: NOW })
    const service = build([
      tool({
        tool: 'commitment-propose',
        proposal: { action: 'dismiss', id: COMMITMENT },
      }),
      'Proposed it.',
    ])
    await ask(service, 'drop the venue')
    const [proposal] = proposals()
    expect(dismiss(service, proposal as Proposal)).toEqual({
      ok: true,
      data: { proposalId: proposal?.proposalId, status: 'dismissed' },
    })
    expect(open()).toEqual(['Book the venue:active'])
    expect(decisions()).toEqual([{ kind: 'dismissed', action: 'commitment.dismiss' }])
  })

  it('lists the open commitments to the agent, and nothing already settled', async () => {
    addCommitment(db, { text: 'Send the invoice', id: COMMITMENT, now: NOW })
    addCommitment(db, {
      text: 'Old task',
      id: '00000000-0000-4000-8000-000000000002',
      now: NOW,
    })
    setCommitmentStatus(db, {
      id: '00000000-0000-4000-8000-000000000002',
      status: 'done',
      now: NOW,
    })
    const service = build([tool({ tool: 'commitment-list' }), 'Nothing else.'])
    await ask(service)
    // The second model round sees the tool result, not the raw store.
    expect(prompts[1]).toContain(`${COMMITMENT} Send the invoice`)
    expect(prompts[1]).not.toContain('Old task')
  })

  it('never publishes a proposal when the ask fails after the tool round', async () => {
    const service = build(
      [
        tool({ tool: 'commitment-propose', proposal: { action: 'add', text: 'Send the invoice' } }),
        'continuing',
      ],
      true,
    )
    await ask(service)
    expect(proposals()).toEqual([])
  })

  it('can propose the same text again after a dismissal', async () => {
    const proposeAdd = tool({
      tool: 'commitment-propose',
      proposal: { action: 'add', text: 'Send the invoice' },
    })
    const service = build([proposeAdd, 'one', proposeAdd, 'two'])
    await ask(service, 'first')
    const [first] = proposals()
    dismiss(service, first as Proposal)
    await ask(service, 'again')
    expect(proposals()).toHaveLength(2)
  })

  it('lists the newest commitments and drops the oldest, saying how many', async () => {
    for (let n = 0; n < 25; n += 1) {
      addCommitment(db, { text: `Task ${n}`, id: rowId(n), now: NOW + n })
    }
    const service = build([tool({ tool: 'commitment-list' }), 'Nothing else.'])
    await ask(service)
    expect(prompts[1]).toContain(`${rowId(24)} Task 24`)
    expect(prompts[1]).not.toContain(`${rowId(0)} Task 0`)
    expect(prompts[1]).toContain('5 older omitted')
  })

  it('does not propose the same commitment change again after Kanit dismissed it', async () => {
    addCommitment(db, { text: 'Book the venue', id: COMMITMENT, now: NOW })
    const change = tool({
      tool: 'commitment-propose',
      proposal: { action: 'complete', id: COMMITMENT },
    })
    const service = build([change, 'one', change, 'two'])
    await ask(service, 'first')
    const [first] = proposals()
    dismiss(service, first as Proposal)
    await ask(service, 'again')
    // A commitment id is a durable target: the dismissal sticks.
    expect(proposals()).toHaveLength(1)
  })

  it('prefers the tool-prepared action over a fenced one in the same answer', async () => {
    db.orm
      .insert(inboxItems)
      .values({
        id: 'welcome',
        title: 'Welcome',
        body: 'body',
        source: 'Nexuus',
        receivedAt: new Date(NOW),
        read: false,
      })
      .run()
    const fenced = `\n\`\`\`nexuus-action\n${JSON.stringify({ action: 'inbox.mark_read', params: { itemId: 'welcome' } })}\n\`\`\`\n`
    const service = build([
      tool({ tool: 'commitment-propose', proposal: { action: 'add', text: 'Send the invoice' } }),
      `Here you go.${fenced}`,
    ])
    await ask(service)
    expect(proposals().map((row) => row.action)).toEqual(['commitment.add'])
  })

  it('does not propose a change to a commitment that is not open', async () => {
    const service = build([
      tool({
        tool: 'commitment-propose',
        proposal: { action: 'complete', id: COMMITMENT },
      }),
      'Nothing else.',
    ])
    await ask(service)
    expect(proposals()).toEqual([])
  })
})
