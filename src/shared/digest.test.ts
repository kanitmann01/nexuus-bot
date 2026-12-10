import { describe, expect, it } from 'vitest'
import { type Digest, digestSchema } from './digest'

const source = (id: 'workbook' | 'calendar' | 'mail') =>
  ({ id, status: 'quiet', count: 0, note: `${id} is quiet.` }) as const

const digest = (sources: ReturnType<typeof source>[]): Digest => ({
  generatedAt: 1_772_611_200_000,
  note: 'Nothing in your digest yet.',
  commitments: [],
  changes: [],
  sources,
})

describe('digestSchema', () => {
  it('accepts one state per source', () => {
    expect(
      digestSchema.safeParse(digest([source('workbook'), source('calendar'), source('mail')]))
        .success,
    ).toBe(true)
  })

  it('rejects a fourth source', () => {
    expect(
      digestSchema.safeParse(
        digest([source('workbook'), source('calendar'), source('mail'), source('mail')]),
      ).success,
    ).toBe(false)
  })

  it('rejects the same source twice', () => {
    expect(digestSchema.safeParse(digest([source('mail'), source('mail')])).success).toBe(false)
  })
})
