// @vitest-environment node
// #75 reworked to the North Star: commitments are the agent's tools and its
// proposals, not a manual to-do form. The agent lists them, proposes a new one
// or a change, and Kanit's accept/dismiss decision both applies the change and
// feeds the learning ledger.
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
import { createMemoryGate } from '../memory/memory-gate'
import { createModelCallLedger } from '../model/model-call-ledger'
import { createAskService } from './ask-service'

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
const navigationTargets = { appFileUrl: APP_URL, devServerUrl: undefined }
const REQUEST = '00000000-0000-4000-8000-000000000075'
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

const build = (texts: string[]) => {
  let next = 0
  const provider = {
    chat: vi.fn(),
    stream: async function* (question: string) {
      prompts.push(question)
      const text = texts[next++] ?? 'Nothing else.'
      yield { type: 'text' as const, text }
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
    payload: { requestId: REQUEST, question },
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
