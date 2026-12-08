// Behaviour of the ported mood tables (slice B1 of #106). The expected values come from the
// generated golden or from the documented contract in the source JSDoc, never from the port.
import { describe, expect, it } from 'vitest'
import golden from './__fixtures__/face-parity.json'
import {
  comparePriority,
  DONE_DURATION_MS,
  FACE_MOODS,
  FACE_PRIORITY_ORDER,
  type FaceMood,
  type FacePriority,
  formatFaceTooltip,
  MOOD_DEFAULT_LABELS,
  MOOD_POSES,
  resolveActivityPriority,
} from './moods'
import { AGENT_NAME } from './name'

describe('default labels', () => {
  it('has exactly one label per mood, in mood order', () => {
    expect(Object.keys(MOOD_DEFAULT_LABELS)).toStrictEqual([...FACE_MOODS])
  })

  it.each([
    ['idle', 'Ready'],
    ['listening', 'Listening'],
    ['thinking', 'Thinking'],
    ['reading', 'Reading'],
    ['working', 'Working'],
    ['waiting', 'Waiting for you'],
    ['blocked', 'Needs attention'],
    ['done', 'Done'],
  ] as const)('%s reads "%s"', (mood, label) => {
    expect(MOOD_DEFAULT_LABELS[mood]).toBe(label)
    expect(golden.moodDefaultLabels[mood]).toBe(label)
  })
})

describe('tooltip text', () => {
  it('idle without a label is the bare agent name', () => {
    expect(formatFaceTooltip('idle')).toBe(AGENT_NAME)
  })

  it.each(FACE_MOODS.filter((m) => m !== 'idle'))(
    '%s without a label is "Name: default label"',
    (mood) => {
      expect(formatFaceTooltip(mood)).toBe(`Nexuus Bot: ${MOOD_DEFAULT_LABELS[mood]}`)
    },
  )

  it.each(FACE_MOODS)('%s with a custom label prefers the label, even for idle', (mood) => {
    expect(formatFaceTooltip(mood, 'Syncing notes')).toBe('Nexuus Bot: Syncing notes')
  })

  it('trims surrounding whitespace in the label', () => {
    expect(formatFaceTooltip('working', '\t  Indexing \n')).toBe('Nexuus Bot: Indexing')
  })

  it('falls back to the default text for empty and whitespace-only labels', () => {
    expect(formatFaceTooltip('blocked', '')).toBe('Nexuus Bot: Needs attention')
    expect(formatFaceTooltip('blocked', '  \n ')).toBe('Nexuus Bot: Needs attention')
    expect(formatFaceTooltip('idle', '   ')).toBe('Nexuus Bot')
  })

  it('treats an explicit undefined label like no label', () => {
    expect(formatFaceTooltip('done', undefined)).toBe('Nexuus Bot: Done')
  })

  it('matches the golden text for every mood', () => {
    for (const mood of FACE_MOODS) {
      expect(formatFaceTooltip(mood)).toBe(golden.tooltipByMood[mood].withoutLabel)
    }
  })
})

describe('comparePriority', () => {
  const order = [...FACE_PRIORITY_ORDER]

  it('orders request > done > blocked > waiting > pass > listening > idle', () => {
    expect(order).toStrictEqual([
      'request',
      'done',
      'blocked',
      'waiting',
      'pass',
      'listening',
      'idle',
    ])
  })

  it('is zero for a priority against itself', () => {
    for (const p of order) expect(comparePriority(p, p)).toBe(0)
  })

  it('is negative when the first outranks the second, positive otherwise', () => {
    for (const [i, a] of order.entries()) {
      for (const [j, b] of order.entries()) {
        if (i < j) expect(comparePriority(a, b)).toBeLessThan(0)
        if (i > j) expect(comparePriority(a, b)).toBeGreaterThan(0)
      }
    }
  })

  it('is antisymmetric', () => {
    for (const a of order) {
      for (const b of order) expect(comparePriority(a, b) + comparePriority(b, a)).toBe(0)
    }
  })

  it('is the index distance in the order table (source contract)', () => {
    expect(comparePriority('request', 'idle')).toBe(-6)
    expect(comparePriority('idle', 'request')).toBe(6)
    expect(comparePriority('done', 'blocked')).toBe(-1)
  })

  it('sorts a shuffled list back into precedence order', () => {
    const shuffled: FacePriority[] = ['idle', 'pass', 'request', 'listening', 'blocked', 'done']
    expect([...shuffled].sort(comparePriority)).toStrictEqual([
      'request',
      'done',
      'blocked',
      'pass',
      'listening',
      'idle',
    ])
  })

  it('agrees with the golden matrix', () => {
    for (const a of order) {
      for (const b of order) {
        expect(comparePriority(a, b)).toBe(golden.comparePriorityMatrix[a][b])
      }
    }
  })
})

describe('resolveActivityPriority', () => {
  it.each(['done', 'blocked', 'waiting'] as const)(
    '%s keeps its own tier whatever the source',
    (mood) => {
      expect(resolveActivityPriority(mood)).toBe(mood)
      expect(resolveActivityPriority(mood, 'request')).toBe(mood)
      expect(resolveActivityPriority(mood, 'pass')).toBe(mood)
    },
  )

  it.each(['thinking', 'reading', 'working'] as const)(
    '%s is "request" for a request source and "pass" otherwise',
    (mood) => {
      expect(resolveActivityPriority(mood, 'request')).toBe('request')
      expect(resolveActivityPriority(mood, 'pass')).toBe('pass')
      expect(resolveActivityPriority(mood)).toBe('pass')
    },
  )

  it('listening is its own tier unless the source says pass', () => {
    expect(resolveActivityPriority('listening')).toBe('listening')
    expect(resolveActivityPriority('listening', 'request')).toBe('listening')
    expect(resolveActivityPriority('listening', 'pass')).toBe('pass')
  })

  it('idle is the lowest tier unless the source says pass (source quirk, locked by golden)', () => {
    expect(resolveActivityPriority('idle')).toBe('idle')
    expect(resolveActivityPriority('idle', 'request')).toBe('idle')
    expect(resolveActivityPriority('idle', 'pass')).toBe('pass')
  })

  it('returns a tier that exists in FACE_PRIORITY_ORDER for every mood and source', () => {
    for (const mood of FACE_MOODS) {
      for (const source of [undefined, 'request', 'pass'] as const) {
        expect(FACE_PRIORITY_ORDER).toContain(resolveActivityPriority(mood, source))
      }
    }
  })

  it('matches the golden matrix', () => {
    for (const mood of FACE_MOODS as readonly FaceMood[]) {
      const row = golden.resolveActivityPriorityMatrix[mood]
      expect(resolveActivityPriority(mood)).toBe(row.noSource)
      expect(resolveActivityPriority(mood, 'request')).toBe(row.request)
      expect(resolveActivityPriority(mood, 'pass')).toBe(row.pass)
    }
  })
})

describe('DONE_DURATION_MS and poses', () => {
  it('DONE_DURATION_MS matches the golden', () => {
    expect(DONE_DURATION_MS).toBe(golden.doneDurationMs)
  })

  it('every mood has a pose with a known eye shape', () => {
    for (const mood of FACE_MOODS) {
      expect(['capsule', 'flat', 'arc', 'chevron']).toContain(MOOD_POSES[mood].eyeShape)
    }
  })

  it('only blocked is flat and only done is an arc (source poses)', () => {
    expect(FACE_MOODS.filter((m) => MOOD_POSES[m].eyeShape === 'flat')).toStrictEqual(['blocked'])
    expect(FACE_MOODS.filter((m) => MOOD_POSES[m].eyeShape === 'arc')).toStrictEqual(['done'])
  })
})
