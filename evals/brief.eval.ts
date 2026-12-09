// Real-model brief eval. Not a PR gate: run `pnpm eval` with
// NEXUUS_EVAL_BASE_URL / NEXUUS_EVAL_API_KEY. Without an endpoint it skips.
import { expect, test } from 'vitest'
import { generateBrief } from '../src/main/brief/agent-brief'
import { createModelClient } from '../src/main/model/model-client'
import { DEFAULT_MODEL_NAME } from '../src/main/model/model-settings'
import type { WorkbookDeltaResult } from '../src/shared/workbook'
import { evalFetch } from './gateway-fetch.ts'

const config = {
  baseUrl: process.env.NEXUUS_EVAL_BASE_URL?.trim() ?? '',
  apiKey: process.env.NEXUUS_EVAL_API_KEY?.trim() ?? '',
  model: process.env.NEXUUS_EVAL_MODEL?.trim() || DEFAULT_MODEL_NAME,
}
const NOW = 1_772_611_200_000
const model = createModelClient({ readConfig: () => config, fetch: evalFetch, timeoutMs: 60_000 })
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
const brief = async (change: string, amount: string, item: string, known: string) => {
  const result = await generateBrief({
    workbook: { ok: true, result: workbook(change, amount) },
    inbox: [{ id: 'u1', title: item, body: '', source: 'mail', receivedAt: NOW, read: false }],
    dataSourcePath: 'data',
    now: NOW,
    model,
    knowledge: [{ id: 'm1', kind: 'fact', content: known }],
  })
  if (result.narrative?.status !== 'ok') throw new Error(result.narrative?.message ?? 'no brief')
  return result.narrative.text.toLowerCase()
}

test.skipIf(config.baseUrl === '' || config.apiKey === '')(
  'the brief follows the data and what the agent knows',
  async () => {
    const rent = await brief(
      'Rent for March',
      '180000',
      'Lease renewal from Priya',
      'Kanit is budgeting for a house',
    )
    const travel = await brief(
      'Conference ticket',
      '90000',
      'Dentist appointment',
      'Kanit dislikes unnecessary travel',
    )

    // Two distinct specifics per case, and the amount is explained rather than echoed as raw cents.
    expect(rent).toMatch(/rent/i)
    expect(rent).toMatch(/lease|priya/i)
    expect(rent).not.toContain('180000')
    expect(travel).toMatch(/conference|ticket/i)
    expect(travel).toMatch(/dentist/i)
    expect(travel).not.toContain('90000')
    // The focus follows the data instead of staying on one template.
    expect(travel).not.toMatch(/rent|lease|priya/i)
    expect(travel).not.toBe(rent)
    expect(rent).not.toContain('opening brief:')
  },
)
