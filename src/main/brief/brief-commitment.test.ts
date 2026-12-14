// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { briefSchema } from '../../shared/brief'
import { briefManifest } from './agent-brief'
import { type ComposeBriefInput, composeBrief } from './compose-brief'

const NOW = 1_772_611_200_000

const base = (): ComposeBriefInput => ({
  workbook: {
    ok: true,
    result: {
      status: 'ok',
      baselineCapturedAt: NOW,
      windowCovered: true,
      delta: { added: [], removed: [], changed: [] },
    },
  },
  inbox: [],
  dataSourcePath: 'C:/data',
  now: NOW,
})

describe('brief commitment section', () => {
  it('carries a cached commitment section through composition and schema', () => {
    const brief = composeBrief({
      ...base(),
      commitment: {
        meetingUid: 'evt-1',
        meetingSummary: 'Budget review',
        meetingStartsAt: NOW + 3_600_000,
        tracked: true,
        openItems: ['Prepare questions'],
        ownerOpenCount: 2,
      },
    })
    expect(brief.commitment?.openItems).toEqual(['Prepare questions'])
    expect(briefSchema.parse(brief).commitment?.ownerOpenCount).toBe(2)
    expect(briefManifest(brief, [])).toContain('brief:commitment:evt-1')
  })

  it('stays absent when no cached breakdown exists, so nothing is counted', () => {
    const brief = composeBrief(base())
    expect('commitment' in brief).toBe(false)
    expect(briefManifest(brief, [])).not.toEqual(
      expect.arrayContaining([expect.stringContaining('brief:commitment:')]),
    )
  })
})
