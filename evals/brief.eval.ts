import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { generateBrief, readBriefKnowledge } from '../src/main/brief/agent-brief'
import { openDatabase } from '../src/main/database/database'
import { createMemoryGate } from '../src/main/memory/memory-gate'
import { createModelCallLedger } from '../src/main/model/model-call-ledger'
import { createModelClient } from '../src/main/model/model-client'
import { DEFAULT_MODEL_NAME } from '../src/main/model/model-settings'
import type { WorkbookDeltaResult } from '../src/shared/workbook'

const config = {
  baseUrl: process.env.NEXUUS_EVAL_BASE_URL?.trim() ?? '',
  apiKey: process.env.NEXUUS_EVAL_API_KEY?.trim() ?? '',
  model: process.env.NEXUUS_EVAL_MODEL?.trim() || DEFAULT_MODEL_NAME,
}
const NOW = 1_772_611_200_000
const workbook = (text: string, amount: string): WorkbookDeltaResult => ({
  status: 'ok',
  baselineCapturedAt: NOW - 3_600_000,
  windowCovered: true,
  delta: {
    added: [],
    removed: [],
    changed: [
      {
        before: { id: 'c1', text, amountCents: '0', updatedAt: '2026-03-03T07:00:00Z' },
        after: { id: 'c1', text, amountCents: amount, updatedAt: '2026-03-03T08:00:00Z' },
      },
    ],
  },
})

/** One call through the shipped path: gate-backed knowledge, generateBrief and the real ledger. */
const brief = async (change: string, amount: string, item: string, known: string) => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-eval-'))
  const db = openDatabase(dir)
  let sent = ''
  try {
    const gate = createMemoryGate({ database: db, ledger: createModelCallLedger(db) })
    gate.request({ op: 'remember', actor: 'agent', kind: 'fact', content: known, reason: 'eval' })
    const result = await generateBrief({
      workbook: { ok: true, result: workbook(change, amount) },
      inbox: [{ id: 'u1', title: item, body: '', source: 'mail', receivedAt: NOW, read: false }],
      dataSourcePath: 'data',
      now: NOW,
      model: createModelClient({
        readConfig: () => config,
        fetch: (url, init) => {
          const body = JSON.parse(String(init?.body))
          sent = JSON.stringify(body.messages)
          body.temperature = Number(process.env.NEXUUS_EVAL_TEMPERATURE ?? 0)
          return fetch(url, { ...init, body: JSON.stringify(body) })
        },
        timeoutMs: Number(process.env.NEXUUS_EVAL_OVERALL_MS ?? 60_000),
        ledger: createModelCallLedger(db),
      }),
      knowledge: readBriefKnowledge(gate),
    })
    expect(db.sqlite.prepare('SELECT purpose, outcome FROM model_calls').all()).toEqual([
      { purpose: 'brief', outcome: 'complete' },
    ])
    // An empty recall would still pass without this: the seeded fact must reach the prompt.
    expect(sent).toContain(known)
    if (result.narrative?.status !== 'ok') throw new Error(result.narrative?.message ?? 'no brief')
    return result.narrative.text.toLowerCase()
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

test.skipIf(config.baseUrl === '' || config.apiKey === '')(
  'the brief follows the data and what the agent knows',
  async () => {
    const [rent, travel] = await Promise.all([
      brief('Rent for March', '180000', 'Lease renewal from Priya', 'budgeting for a house'),
      brief('Conference ticket', '90000', 'Dentist appointment', 'avoids unnecessary travel'),
    ])

    // Two distinct specifics per case, and the amount is explained rather than echoed as raw cents.
    expect(rent).toMatch(/\brent\b/i)
    expect(rent).toMatch(/lease|priya/i)
    expect(rent).not.toContain('180000')
    expect(travel).toMatch(/conference|ticket/i)
    expect(travel).toMatch(/dentist/i)
    expect(travel).not.toContain('90000')
    // The focus follows the data instead of staying on one template.
    expect(travel).not.toMatch(/\brent\b|lease|priya/i)
    expect(travel).not.toBe(rent)
    expect(rent).not.toContain('opening brief:')
  },
)
