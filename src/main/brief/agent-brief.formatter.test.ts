// @vitest-environment node
// Pins that the brief reads memory through the ask path's capped formatter, not its own read.
import { describe, expect, it, vi } from 'vitest'
import type { ModelChatOutcome } from '../../shared/model'
import {
  formatMemoryCandidates,
  MAX_MEMORY_CANDIDATES_BYTES,
  MAX_MEMORY_ENTRY_BYTES,
  withMemoryCandidates,
} from '../ask/ask-memory'
import type { MemoryGate, MemoryRecord } from '../memory/memory-gate'
import {
  BRIEF_MEMORY_REASON,
  briefManifest,
  briefPrompt,
  generateBrief,
  readBriefKnowledge,
} from './agent-brief'
import { composeBrief } from './compose-brief'

const NOW = 1_772_611_200_000
const bytes = (text: string): number => new TextEncoder().encode(text).length
// Far more memories than the cap admits, each distinguishable by a unique marker.
const rows = (count: number, size = 300): MemoryRecord[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `mem-${String(index).padStart(3, '0')}`,
    kind: 'fact',
    content: `MARK${String(index).padStart(3, '0')} ${'x'.repeat(size)}`,
  })) as MemoryRecord[]
const gateOf = (data: unknown) => {
  const request = vi.fn(() => ({ ok: true as const, data }))
  return { gate: { request } as unknown as MemoryGate, request }
}
const model = () => {
  const prompts: string[] = []
  const chat = vi.fn(async (request: { prompt: string }): Promise<ModelChatOutcome> => {
    prompts.push(request.prompt)
    return { ok: true, data: { text: 'ok', model: 'm' } }
  })
  return { prompts, chat }
}
const empty = {
  workbook: {
    ok: true as const,
    result: {
      status: 'no-baseline' as const,
      baselineCapturedAt: null,
      windowCovered: false,
      delta: { added: [], removed: [], changed: [] },
    },
  },
  inbox: [],
  dataSourcePath: 'data',
  now: NOW,
}
const markers = (text: string): string[] => text.match(/MARK\d{3}/g) ?? []

describe('the brief reads memory through the ask path formatter', () => {
  const many = rows(40)

  it('admits exactly the entries the ask path admits, fewer than are stored', () => {
    const { gate } = gateOf(many)
    const entries = readBriefKnowledge(gate)
    const asked = withMemoryCandidates(gate, 'q')

    expect(entries.length).toBeGreaterThan(0)
    expect(entries.length).toBeLessThan(many.length)
    expect(entries.map((entry) => entry.id)).toEqual(asked.entries.map((entry) => entry.id))
    expect(entries).toEqual(formatMemoryCandidates(many, '').entries)
  })

  it('keeps the memory section of the prompt within the cap and manifests only what it sent', async () => {
    const { gate } = gateOf(many)
    const { prompts, chat } = model()
    const brief = await generateBrief({
      ...empty,
      model: { chat },
      knowledge: readBriefKnowledge(gate),
    })

    const sent = markers(prompts[0] ?? '')
    const admitted = formatMemoryCandidates(many, '').entries
    expect(sent).toHaveLength(admitted.length)
    expect(sent.length).toBeLessThan(many.length)
    const section = (prompts[0] ?? '').split('\n\n')[0] ?? ''
    expect(bytes(section)).toBeLessThanOrEqual(MAX_MEMORY_CANDIDATES_BYTES)
    if (brief.narrative?.status !== 'ok') throw new Error('expected a narrative')
    expect(brief.narrative.manifest.filter((entry) => entry.startsWith('brief:memory:'))).toEqual(
      admitted.map((entry) => `brief:memory:${entry.id}`),
    )
  })

  it('caps even when a caller hands generateBrief an uncapped list', async () => {
    const { prompts, chat } = model()
    await generateBrief({ ...empty, model: { chat }, knowledge: many })
    expect(markers(prompts[0] ?? '')).toHaveLength(formatMemoryCandidates(many, '').entries.length)
    expect(markers(prompts[0] ?? '').length).toBeLessThan(many.length)
  })

  it('truncates one oversized memory to the per-entry cap', () => {
    const [big] = rows(1, 5000)
    const prompt = briefPrompt(composeBrief(empty), [big as MemoryRecord])
    expect(prompt).toContain('MARK000')
    expect(bytes(prompt.split('\n\n')[0] ?? '')).toBeLessThanOrEqual(MAX_MEMORY_CANDIDATES_BYTES)
    expect(prompt.split('x').length - 1).toBeLessThanOrEqual(MAX_MEMORY_ENTRY_BYTES)
  })

  it('recalls once through the gate with the brief reason, as the agent', () => {
    const { gate, request } = gateOf(many)
    readBriefKnowledge(gate)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith({
      op: 'recall',
      actor: 'agent',
      reason: BRIEF_MEMORY_REASON,
    })
  })

  it('yields nothing without a gate, on a refusal, or on non-array data', () => {
    expect(readBriefKnowledge(undefined)).toEqual([])
    expect(readBriefKnowledge(gateOf(null).gate)).toEqual([])
    expect(readBriefKnowledge(gateOf([]).gate)).toEqual([])
    const refused = { request: () => ({ ok: false, error: { code: 'DENIED' } }) }
    expect(readBriefKnowledge(refused as never)).toEqual([])
  })

  it('stores no raw memory text in the manifest or the narrative', async () => {
    const { chat } = model()
    const brief = await generateBrief({
      ...empty,
      model: { chat },
      knowledge: readBriefKnowledge(gateOf(many).gate),
    })
    expect(JSON.stringify(brief.narrative)).not.toMatch(/MARK\d{3}|xxxx/)
    expect(briefManifest(brief, many.slice(0, 2)).join()).not.toMatch(/MARK|xxxx/)
  })
})
