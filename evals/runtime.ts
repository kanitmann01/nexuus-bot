// Headless Nexuus context for the shared eval runner: the real memory gate,
// ask service and model client, with no Electron. A scenario drives the same
// main-process path the packaged app uses; only the endpoint is supplied.

import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAskService } from '../src/main/ask/ask-service'
import { createStoreReader, type StoreRead } from '../src/main/ask/store-reads'
import { type DatabaseHandle, openDatabase } from '../src/main/database/database'
import { inboxItems } from '../src/main/database/schema'
import { MAIL_FOLDER_SETTING_KEY, setSetting } from '../src/main/database/settings-repository'
import {
  createLearning,
  type FeedbackEvent,
  type FeedbackKind,
} from '../src/main/learning/learning'
import { createMemoryGate, type MemoryGate, type MemoryKind } from '../src/main/memory/memory-gate'
import { createModelCallLedger } from '../src/main/model/model-call-ledger'
import type { ModelClient } from '../src/main/model/model-client'
import type { NavigationTargets } from '../src/main/security'
import type { AskEvent } from '../src/shared/ask'

/** The renderer URL the ask service trusts; no Electron window is involved. */
export const EVAL_SENDER_URL = 'file:///eval/index.html'
const NAVIGATION_TARGETS: NavigationTargets = {
  appFileUrl: EVAL_SENDER_URL,
  devServerUrl: undefined,
}

/** `recorded` seeds memory; the controls make every learning case fail. */
export type EvalMode = 'recorded' | 'empty-store' | 'learning-disabled'

export interface AskOutcome {
  readonly answer: string
  readonly sources: readonly string[]
  readonly error?: string
}

export interface EvalRuntime {
  readonly mode: EvalMode
  readonly memoryEnabled: boolean
  ask(question: string): Promise<AskOutcome>
  /** Returns the memory id, or undefined when the control disables seeding. */
  remember(kind: MemoryKind, content: string): string | undefined
  correct(id: string, content: string): void
  forget(id: string): void
  /** Closes and reopens the same profile, as a later app launch would. */
  restart(): Promise<void>
  /** Records one owner decision; a control records nothing. Returns the event id. */
  recordFeedback(kind: FeedbackKind, itemId: string): string | undefined
  listFeedback(): readonly FeedbackEvent[]
  /** Writes the model's own conclusion through the gate and returns the belief id. */
  keepBelief(statement: string, reason: string, evidence: readonly string[]): string | undefined
  /** Writes a reusable skill through the gate and returns its id. */
  keepSkill(name: string, steps: string, reason: string): string | undefined
  /** What the agent's reflection tool reads: stored beliefs and skills, bounded. */
  reflect(): string
  /** One stored skill as the agent would read it, or null. */
  readSkill(id: string): string | null
  explainBelief(
    id: string,
  ): { readonly content: string; readonly evidence: readonly FeedbackEvent[] } | null
  /** The newest active belief, as the next run's memory read would see it. */
  latestBelief(): { readonly content: string; readonly evidence: readonly string[] } | null
  /** The newest active skill, or null when the agent never wrote one. */
  latestSkill(): { readonly id: string; readonly content: string; readonly reason: string } | null
  /** Whether a tool ran since the last restart, as the fed-back result names it. */
  usedTool(name: string): boolean
  /** The store reads the ask made since the last restart, in order. */
  readStores(): readonly StoreRead[]
  /** Seeds one unread inbox item; a control seeds nothing. */
  seedInboxItem(item: { readonly id: string; readonly title: string; readonly body: string }): void
  /** Writes one .eml and points the mail setting at its folder; a control seeds nothing. */
  seedMailThread(input: { readonly subject: string; readonly sender: string }): void
  /** One memory row's status (`active`, `corrected`, `forgotten`), or null when absent. */
  memoryStatus(id: string): string | null
  /** Whether a later run would still propose this target. */
  wouldPropose(itemId: string): boolean
  dispose(): void
}

export interface RuntimeLease {
  readonly runtime: EvalRuntime
  dispose(): void
}

const REASON = 'eval scenario records a preference'
const CORRECTION_REASON = 'eval scenario applies owner feedback'
const FORGET_REASON = 'eval scenario forgot a memory'

/** One fake renderer: it receives ask events and never navigates. */
const createSender = (events: () => AskEvent[]) => ({
  send: (_channel: string, payload: unknown): void => {
    events().push(payload as AskEvent)
  },
  isDestroyed: (): boolean => false,
  on: (): void => {},
  getURL: (): string => EVAL_SENDER_URL,
})

/**
 * Opens a disposable profile and the real ask stack. `makeProvider` receives
 * the current ledger, so a real-model client logs every call and a stub can
 * stay offline; a restart builds both again over the same database file.
 */
export const createRuntime = async ({
  mode,
  makeProvider,
}: {
  readonly mode: EvalMode
  readonly makeProvider: (ledger: ReturnType<typeof createModelCallLedger>) => ModelClient
}): Promise<RuntimeLease> => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexuus-eval-'))
  let database: DatabaseHandle = openDatabase(dataDir)
  let events: AskEvent[] = []
  /** Prompts the model saw since the last restart, for tool-use assertions. */
  let prompts: string[] = []
  let memory: MemoryGate | undefined
  let ask: ReturnType<typeof createAskService>
  let learning: ReturnType<typeof createLearning> | undefined
  let sender = createSender(() => events)
  let storeReads: StoreRead[] = []

  const build = (): void => {
    const ledger = createModelCallLedger(database)
    memory = mode === 'learning-disabled' ? undefined : createMemoryGate({ database, ledger })
    learning = memory ? createLearning({ database, memory }) : undefined
    storeReads = []
    const store = createStoreReader({
      database,
      dataSourcePath: () => dataDir,
      env: {},
    })
    const provider = makeProvider(ledger)
    const stream = provider.stream?.bind(provider)
    ask = createAskService({
      provider: stream
        ? {
            ...provider,
            stream: (question, signal, onActivity) => {
              prompts.push(question)
              return stream(question, signal, onActivity)
            },
          }
        : provider,
      navigationTargets: NAVIGATION_TARGETS,
      database,
      confirm: async () => false,
      memory,
      readStore: (read, signal) => {
        storeReads.push(read)
        return store(read, signal)
      },
    })
  }
  build()

  const seeded = (): MemoryGate | undefined => (mode === 'recorded' ? memory : undefined)

  const runtime: EvalRuntime = {
    mode,
    memoryEnabled: memory !== undefined,
    async ask(question) {
      events = []
      const requestId = randomUUID()
      const result = await ask.start({
        sender,
        senderUrl: EVAL_SENDER_URL,
        payload: { requestId, question },
      })
      if (!result.ok) return { answer: '', sources: [], error: result.error.message }
      const mine = events.filter((event) => event.requestId === requestId)
      const end = mine.find((event) => event.type === 'end')
      const answer = mine
        .filter((event) => event.type === 'chunk')
        .map((event) => event.text)
        .join('')
      if (!end) return { answer, sources: [], error: 'the ask stream ended without an end event' }
      if (end.type !== 'end') return { answer, sources: [], error: 'unexpected ask event' }
      if (end.reason === 'complete') return { answer, sources: end.sources.map((s) => s.name) }
      if (end.reason === 'cancelled') return { answer, sources: [], error: 'cancelled' }
      return { answer, sources: [], error: end.error.message }
    },
    remember(kind, content) {
      const gate = seeded()
      if (!gate) return undefined
      const result = gate.request({ op: 'remember', actor: 'agent', reason: REASON, kind, content })
      if (!result.ok) throw new Error(`remember failed: ${result.error.message}`)
      return (result.data as { id: string }).id
    },
    correct(id, content) {
      const gate = seeded()
      if (!gate) return
      const result = gate.request({
        op: 'correct',
        actor: 'agent',
        reason: CORRECTION_REASON,
        id,
        content,
      })
      if (!result.ok) throw new Error(`correct failed: ${result.error.message}`)
    },
    forget(id) {
      const gate = seeded()
      if (!gate) return
      const result = gate.request({ op: 'forget', actor: 'agent', reason: FORGET_REASON, id })
      if (!result.ok) throw new Error(`forget failed: ${result.error.message}`)
    },
    async restart() {
      database.close()
      database = openDatabase(dataDir)
      events = []
      prompts = []
      sender = createSender(() => events)
      build()
    },
    recordFeedback(kind, itemId) {
      if (mode !== 'recorded' || !learning) return undefined
      return learning.feedback.record(kind, {
        action: 'inbox.mark_read',
        itemId,
        proposalId: randomUUID(),
      }).id
    },
    listFeedback: () => (learning ? learning.list() : []),
    keepBelief(statement, reason, evidence) {
      if (!learning) return undefined
      const result = learning.keep({ statement, reason, evidence })
      if (!result.ok || Array.isArray(result.data)) return undefined
      return (result.data as { id: string }).id
    },
    explainBelief(id) {
      const explanation = learning?.explain(id)
      return explanation
        ? { content: explanation.belief.content, evidence: explanation.evidence }
        : null
    },
    keepSkill(name, steps, reason) {
      if (mode !== 'recorded' || !learning) return undefined
      const result = learning.keepSkill({ name, steps, reason })
      return result.ok && !Array.isArray(result.data)
        ? (result.data as { id: string }).id
        : undefined
    },
    reflect: () => learning?.reflect() ?? '',
    readSkill(id) {
      const skill = learning?.readSkill(id)
      return skill ? `${skill.content}\nwhy: ${skill.reason}` : null
    },
    latestBelief() {
      const result = memory?.request({
        op: 'recall',
        actor: 'agent',
        reason: 'read the belief the tools wrote',
      })
      if (!result?.ok || !Array.isArray(result.data)) return null
      const row = result.data.find((item) => item.kind === 'belief' && item.status === 'active')
      if (!row) return null
      let evidence: string[] = []
      try {
        const parsed: unknown = JSON.parse(row.evidence ?? '[]')
        if (Array.isArray(parsed))
          evidence = parsed.filter((id): id is string => typeof id === 'string')
      } catch {
        evidence = []
      }
      return { content: row.content, evidence }
    },
    wouldPropose: (itemId) => !learning?.feedback.wasDecided('inbox.mark_read', itemId),
    latestSkill() {
      const result = memory?.request({
        op: 'recall',
        actor: 'agent',
        reason: 'read the skill the model wrote',
        kind: 'skill',
      })
      if (!result?.ok || !Array.isArray(result.data)) return null
      const row = result.data.find((item) => item.status === 'active')
      return row ? { id: row.id, content: row.content, reason: row.reason } : null
    },
    usedTool: (name) => prompts.some((prompt) => prompt.includes(`Tool ${name} result`)),
    readStores: () => storeReads,
    memoryStatus(id) {
      const result = memory?.request({
        op: 'explain',
        actor: 'agent',
        reason: 'read a stored row for the eval',
        id,
      })
      if (!result?.ok) return null
      return Array.isArray(result.data) ? null : (result.data as { status: string }).status
    },
    seedInboxItem(item) {
      if (mode !== 'recorded') return
      database.orm
        .insert(inboxItems)
        .values({
          ...item,
          source: 'eval',
          receivedAt: new Date(),
          read: false,
        })
        .run()
    },
    seedMailThread({ subject, sender: from }) {
      if (mode !== 'recorded') return
      const folder = join(dataDir, 'mail')
      mkdirSync(folder, { recursive: true })
      writeFileSync(
        join(folder, `${randomUUID()}.eml`),
        [
          `From: ${from}`,
          `Subject: ${subject}`,
          `Date: ${new Date().toUTCString()}`,
          `Message-ID: <${randomUUID()}@eval>`,
          '',
          'eval mail body',
          '',
        ].join('\n'),
      )
      setSetting(database, MAIL_FOLDER_SETTING_KEY, folder)
    },
    dispose() {
      database.close()
      rmSync(dataDir, { recursive: true, force: true })
    },
  }
  return {
    runtime,
    dispose: () => runtime.dispose(),
  }
}
