// Parity golden for slice B1 of #106: the ported face tables must equal what the v0.1.2 source
// produced. The golden is generated (see `generator` inside the JSON) and must never be edited or
// regenerated to match a drifted port. One describe block per section so a failure names the drift.
import { describe, expect, it } from 'vitest'
import golden from './__fixtures__/face-parity.json'
import {
  ACTIVE_FACE_CONFIG,
  DEFAULT_FACE_PRESET,
  FACE_PRESET_IDS,
  FACE_PRESETS,
  resolveFaceConfig,
} from './config'
import {
  comparePriority,
  DONE_DURATION_MS,
  FACE_MOODS,
  FACE_PRIORITY_ORDER,
  formatFaceTooltip,
  MOOD_DEFAULT_LABELS,
  MOOD_POSES,
  resolveActivityPriority,
} from './moods'
import { AGENT_INITIALS, AGENT_NAME } from './name'

describe('face parity golden: provenance', () => {
  it('was generated from the pinned source commit', () => {
    expect(golden.sourceSha.startsWith('7e794ae2')).toBe(true)
    expect(golden.sourceSha).toMatch(/^[0-9a-f]{40}$/)
  })

  it('records how it was produced', () => {
    expect(golden.generator.command).toContain('gen.mjs')
    expect(golden.generator.description.length).toBeGreaterThan(20)
  })
})

describe('face parity golden: name', () => {
  it('AGENT_NAME matches', () => {
    expect(AGENT_NAME).toBe(golden.agentName)
    expect(AGENT_NAME).toBe('Nexuus Bot')
  })

  it('AGENT_INITIALS matches', () => {
    expect(AGENT_INITIALS).toBe(golden.agentInitials)
    expect(AGENT_INITIALS).toBe('NB')
  })
})

describe('face parity golden: moods', () => {
  it('FACE_MOODS keeps the eight moods in source order', () => {
    expect([...FACE_MOODS]).toStrictEqual(golden.moods)
    expect(FACE_MOODS).toHaveLength(8)
  })

  it('MOOD_POSES deep-equals the golden for every mood (no stray undefined keys)', () => {
    expect(MOOD_POSES).toStrictEqual(golden.moodPoses)
  })

  it('MOOD_POSES keeps one entry per mood in FACE_MOODS order', () => {
    expect(Object.keys(MOOD_POSES)).toStrictEqual(golden.moods)
  })

  it.each(golden.moods)('MOOD_POSES.%s matches', (mood) => {
    expect(MOOD_POSES[mood as keyof typeof MOOD_POSES]).toStrictEqual(
      golden.moodPoses[mood as keyof typeof golden.moodPoses],
    )
  })

  it('MOOD_DEFAULT_LABELS matches', () => {
    expect(MOOD_DEFAULT_LABELS).toStrictEqual(golden.moodDefaultLabels)
  })

  it('FACE_PRIORITY_ORDER matches, highest precedence first', () => {
    expect([...FACE_PRIORITY_ORDER]).toStrictEqual(golden.priorityOrder)
  })

  it('DONE_DURATION_MS matches', () => {
    expect(DONE_DURATION_MS).toBe(golden.doneDurationMs)
    expect(DONE_DURATION_MS).toBe(1600)
  })
})

describe('face parity golden: tooltip', () => {
  for (const mood of FACE_MOODS) {
    const expected = golden.tooltipByMood[mood]
    it(`formatFaceTooltip(${mood}) without a label`, () => {
      expect(formatFaceTooltip(mood)).toBe(expected.withoutLabel)
    })
    it(`formatFaceTooltip(${mood}, label)`, () => {
      expect(formatFaceTooltip(mood, golden.tooltipLabelInput)).toBe(expected.withLabel)
    })
    it(`formatFaceTooltip(${mood}) trims a padded label`, () => {
      expect(formatFaceTooltip(mood, `  ${golden.tooltipLabelInput}  `)).toBe(
        expected.withPaddedLabel,
      )
    })
    it(`formatFaceTooltip(${mood}) ignores blank and empty labels`, () => {
      expect(formatFaceTooltip(mood, '   ')).toBe(expected.withBlankLabel)
      expect(formatFaceTooltip(mood, '')).toBe(expected.withEmptyLabel)
    })
  }
})

describe('face parity golden: priority', () => {
  it('comparePriority matches for every ordered pair', () => {
    const actual: Record<string, Record<string, number>> = {}
    for (const a of FACE_PRIORITY_ORDER) {
      actual[a] = {}
      for (const b of FACE_PRIORITY_ORDER) {
        const row = actual[a]
        if (row) row[b] = comparePriority(a, b)
      }
    }
    expect(actual).toStrictEqual(golden.comparePriorityMatrix)
  })

  it('golden covers the full 7x7 matrix', () => {
    const rows = Object.values(golden.comparePriorityMatrix)
    expect(rows).toHaveLength(7)
    for (const row of rows) expect(Object.keys(row)).toHaveLength(7)
  })

  it('resolveActivityPriority matches for every mood and source', () => {
    for (const mood of FACE_MOODS) {
      const expected = golden.resolveActivityPriorityMatrix[mood]
      expect({
        mood,
        noSource: resolveActivityPriority(mood),
        request: resolveActivityPriority(mood, 'request'),
        pass: resolveActivityPriority(mood, 'pass'),
      }).toStrictEqual({ mood, ...expected })
    }
  })
})

describe('face parity golden: presets', () => {
  it('DEFAULT_FACE_PRESET is visor', () => {
    expect(DEFAULT_FACE_PRESET).toBe(golden.defaultPreset)
    expect(DEFAULT_FACE_PRESET).toBe('visor')
  })

  it('FACE_PRESET_IDS matches, in source order', () => {
    expect([...FACE_PRESET_IDS]).toStrictEqual(golden.presetIds)
    expect(Object.keys(FACE_PRESETS)).toStrictEqual(golden.presetIds)
  })

  it('FACE_PRESETS deep-equals the golden (body, eyes, motion, every mood pose)', () => {
    expect(FACE_PRESETS).toStrictEqual(golden.presets)
  })

  for (const id of golden.presetIds) {
    const key = id as keyof typeof golden.presets
    it(`FACE_PRESETS.${id}.body`, () => {
      expect(FACE_PRESETS[key].body).toStrictEqual(golden.presets[key].body)
    })
    it(`FACE_PRESETS.${id}.eyes`, () => {
      expect(FACE_PRESETS[key].eyes).toStrictEqual(golden.presets[key].eyes)
    })
    it(`FACE_PRESETS.${id}.motion`, () => {
      expect(FACE_PRESETS[key].motion).toStrictEqual(golden.presets[key].motion)
    })
    it(`FACE_PRESETS.${id}.moods`, () => {
      expect(FACE_PRESETS[key].moods).toStrictEqual(golden.presets[key].moods)
    })
  }

  it('ACTIVE_FACE_CONFIG is the visor preset', () => {
    expect(ACTIVE_FACE_CONFIG).toStrictEqual(golden.activeFaceConfig)
    expect(ACTIVE_FACE_CONFIG).toBe(FACE_PRESETS[DEFAULT_FACE_PRESET])
  })
})

describe('face parity golden: resolveFaceConfig', () => {
  const golden_ = golden.resolveFaceConfigByPreset
  // The override inputs come from the golden so the test cannot drift from the generator.
  const partial = golden_.overrideInputs.partial as Parameters<typeof resolveFaceConfig>[0]
  const moodOverride = golden_.overrideInputs.mood as Parameters<typeof resolveFaceConfig>[0]
  const identity = golden_.overrideInputs.identity as Parameters<typeof resolveFaceConfig>[0]

  it('with no argument returns the default (visor) config', () => {
    expect(resolveFaceConfig()).toStrictEqual(golden_.noArgument)
  })

  it('with a preset id returns that preset', () => {
    for (const id of FACE_PRESET_IDS) {
      expect(resolveFaceConfig(id)).toStrictEqual(golden_.byPresetId[id])
    }
  })

  it('applies a partial override on top of each preset', () => {
    for (const id of FACE_PRESET_IDS) {
      expect(resolveFaceConfig(partial, FACE_PRESETS[id])).toStrictEqual(
        golden_.partialOverride[id],
      )
    }
  })

  it('applies a mood override on top of each preset', () => {
    for (const id of FACE_PRESET_IDS) {
      expect(resolveFaceConfig(moodOverride, FACE_PRESETS[id])).toStrictEqual(
        golden_.moodOverride[id],
      )
    }
  })

  it('applies identity-only overrides (id, description) on top of each preset', () => {
    for (const id of FACE_PRESET_IDS) {
      expect(resolveFaceConfig(identity, FACE_PRESETS[id])).toStrictEqual(
        golden_.identityOverride[id],
      )
    }
  })

  it('uses the active config as the base when none is given', () => {
    expect(resolveFaceConfig(partial)).toStrictEqual(golden_.partialOverrideOnDefaultBase)
    expect(resolveFaceConfig(moodOverride)).toStrictEqual(golden_.moodOverrideOnDefaultBase)
  })
})

describe('face behaviour: resolveFaceConfig purity', () => {
  it('returns the base itself when called with no argument', () => {
    expect(resolveFaceConfig()).toBe(ACTIVE_FACE_CONFIG)
  })

  it('returns the shared preset object for a preset id', () => {
    for (const id of FACE_PRESET_IDS) expect(resolveFaceConfig(id)).toBe(FACE_PRESETS[id])
  })

  it('never mutates the base, the presets or MOOD_POSES when overriding', () => {
    const before = structuredClone({ FACE_PRESETS, MOOD_POSES })
    for (const id of FACE_PRESET_IDS) {
      resolveFaceConfig(
        {
          label: 'x',
          body: { radiusMd: 99 },
          eyes: { widthMd: 99 },
          motion: { easeRate: 99 },
          moods: { idle: { lookX: 9 }, done: { eyeShape: 'flat' } },
        },
        FACE_PRESETS[id],
      )
    }
    expect({ FACE_PRESETS, MOOD_POSES }).toStrictEqual(before)
  })

  it('returns fresh mood poses (not the shared MOOD_POSES objects) when overriding', () => {
    const out = resolveFaceConfig({ label: 'x' })
    for (const mood of FACE_MOODS) {
      expect(out.moods[mood]).not.toBe(MOOD_POSES[mood])
      expect(out.moods[mood]).not.toBe(ACTIVE_FACE_CONFIG.moods[mood])
    }
  })
})
