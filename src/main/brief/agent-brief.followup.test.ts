// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { ModelChatOutcome } from '../../shared/model'
import { type BriefKnowledge, generateBrief } from './agent-brief'
import type { ComposeBriefInput } from './compose-brief'

const input: ComposeBriefInput = {
  workbook: {
    ok: true,
    result: {
      status: 'no-baseline',
      baselineCapturedAt: null,
      windowCovered: false,
      delta: { added: [], removed: [], changed: [] },
    },
  },
  inbox: [],
  dataSourcePath: 'data',
  now: 1_772_611_200_000,
}
const model = (outcome: ModelChatOutcome) => ({ chat: vi.fn(async () => outcome) })
const ok = { ok: true as const, data: { text: 'written', model: 'm' } }
const knowledge: readonly BriefKnowledge[] = Array.from({ length: 25 }, (_, index) => ({
  id: `m${index}`,
  kind: 'fact',
  content: `note ${index}`,
}))

describe('brief followups', () => {
  it('caps the manifest but names what it hid', async () => {
    const brief = await generateBrief({ ...input, model: model(ok), knowledge })
    if (brief.narrative?.status !== 'ok') throw new Error('expected a narrative')
    expect(brief.narrative.manifest).toHaveLength(21)
    expect(brief.narrative.manifest.at(-1)).toBe('brief:more:6')
  })

  it('adds no marker at exactly the cap', async () => {
    const brief = await generateBrief({
      ...input,
      model: model(ok),
      knowledge: knowledge.slice(0, 19),
    })
    if (brief.narrative?.status !== 'ok') throw new Error('expected a narrative')
    expect(brief.narrative.manifest).toHaveLength(20)
    expect(brief.narrative.manifest.join('|')).not.toContain('brief:more:')
  })
})
