// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { Commitment } from '../../shared/digest'
import type { WorkItem, WorkSourceState, WorkView } from '../../shared/work-view'
import { composeDigest, MAX_DIGEST_CHANGES, MAX_DIGEST_COMMITMENTS } from './compose-digest'

const NOW = 1_772_611_200_000

const source = (id: WorkSourceState['id'], status: WorkSourceState['status']): WorkSourceState => ({
  id,
  status,
  count: status === 'ready' ? 1 : 0,
  note: `${id} is ${status}.`,
})

const item = (n: number, sourceId: WorkItem['source'] = 'mail'): WorkItem => ({
  key: `${sourceId}:${n}`,
  source: sourceId,
  title: `Thread ${n}`,
  detail: '',
  at: NOW - n,
  endsAt: null,
  allDay: false,
})

const view = (
  items: WorkItem[],
  sources = [source('workbook', 'quiet'), source('calendar', 'quiet'), source('mail', 'ready')],
): WorkView => ({ generatedAt: NOW, note: 'from the work view', sources, items })

const commitment = (n: number, status: Commitment['status'] = 'active'): Commitment => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  text: `Commitment ${n}`,
  status,
  createdAt: NOW,
  updatedAt: NOW,
})

describe('composeDigest', () => {
  it('is empty, not an error, on an empty data folder', () => {
    const digest = composeDigest({
      commitments: [],
      view: view(
        [],
        [
          source('workbook', 'unavailable'),
          source('calendar', 'unavailable'),
          source('mail', 'quiet'),
        ],
      ),
      now: NOW,
    })
    expect(digest.generatedAt).toBe(NOW)
    expect(digest.commitments).toEqual([])
    expect(digest.changes).toEqual([])
    expect(digest.note).toBe('Nothing in your digest yet.')
    // Every source state stays in the payload; the card renders them.
    expect(digest.sources.map((entry) => entry.id)).toEqual(['workbook', 'calendar', 'mail'])
  })

  it('lists only open commitments, in order, and says what it left out', () => {
    const many = Array.from({ length: MAX_DIGEST_COMMITMENTS + 5 }, (_, n) => commitment(n))
    const digest = composeDigest({
      commitments: [...many, commitment(99, 'done'), commitment(100, 'dismissed')],
      view: view([]),
      now: NOW,
    })
    expect(digest.commitments).toHaveLength(MAX_DIGEST_COMMITMENTS)
    expect(digest.commitments[0]?.text).toBe('Commitment 0')
    expect(digest.commitments.some((row) => row.status !== 'active')).toBe(false)
    expect(digest.note).toBe(
      `${MAX_DIGEST_COMMITMENTS} commitments in your digest. 5 more entries are not shown here.`,
    )
  })

  it('lists the pooled changes in the work view order, capped with a note', () => {
    const items = Array.from({ length: MAX_DIGEST_CHANGES + 3 }, (_, n) => item(n))
    const digest = composeDigest({ commitments: [], view: view(items), now: NOW })
    expect(digest.changes).toHaveLength(MAX_DIGEST_CHANGES)
    expect(digest.changes.map((row) => row.key)).toEqual(
      items.slice(0, MAX_DIGEST_CHANGES).map((row) => row.key),
    )
    expect(digest.note).toBe(
      `${MAX_DIGEST_CHANGES} changes in your digest. 3 more entries are not shown here.`,
    )
  })

  it('counts both lists in one sentence', () => {
    const digest = composeDigest({
      commitments: [commitment(1)],
      view: view([item(2)]),
      now: NOW,
    })
    expect(digest.note).toBe('1 commitment and 1 change in your digest.')
  })

  it('reads a single list without a zero on the other side', () => {
    expect(
      composeDigest({ commitments: [commitment(1), commitment(2)], view: view([]), now: NOW }).note,
    ).toBe('2 commitments in your digest.')
    expect(composeDigest({ commitments: [], view: view([item(1)]), now: NOW }).note).toBe(
      '1 change in your digest.',
    )
  })

  it('drops only the entries another card shows, keeping every source state', () => {
    const digest = composeDigest({
      commitments: [],
      view: view(
        [item(1, 'workbook'), item(2, 'calendar'), item(3, 'mail')],
        [source('workbook', 'ready'), source('calendar', 'ready'), source('mail', 'ready')],
      ),
      now: NOW,
      omitEntries: ['workbook:1', 'mail:3'],
    })
    expect(digest.changes.map((row) => row.key)).toEqual(['calendar:2'])
    expect(digest.sources.map((row) => row.id)).toEqual(['workbook', 'calendar', 'mail'])
    expect(digest.note).toBe('1 change in your digest.')
  })

  it('keeps a second entry from the same source when only the first is omitted', () => {
    const digest = composeDigest({
      commitments: [],
      view: view([item(1, 'mail'), item(2, 'mail')]),
      now: NOW,
      omitEntries: ['mail:1'],
    })
    expect(digest.changes.map((row) => row.key)).toEqual(['mail:2'])
    expect(digest.note).toBe('1 change in your digest.')
  })

  it('does not mutate the commitments or the view it was given', () => {
    const commitments = [commitment(1)]
    const input = view([item(1)])
    const before = JSON.stringify({ commitments, input })
    composeDigest({ commitments, view: input, now: NOW, omitEntries: ['mail:1'] })
    expect(JSON.stringify({ commitments, input })).toBe(before)
  })
})
