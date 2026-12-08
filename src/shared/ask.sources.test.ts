// @vitest-environment node
// RED tests for #40, shared boundary (spec-40-interfaces.md "Smallest shared contract addition";
// issue comment "Scope decision"). The complete end's `sources` list must be a required, strict
// array of `{ name }` whose name is trimmed and non-blank; error and cancelled ends have no
// `sources` variant at all.
import { describe, expect, it } from 'vitest'
import { askEventSchema } from './ask'

const requestId = '00000000-0000-4000-8000-000000000040'
const base = { requestId, seq: 0, type: 'end' as const }
const completeWith = (sources: unknown): unknown => ({ ...base, reason: 'complete', sources })

describe('the complete end: required, strict source metadata', () => {
  it.each<[string, unknown, unknown[] | undefined]>([
    // pins: an empty list is valid and stays empty (not defaulted or dropped)
    ['an empty list', [], []],
    // pins: multiple names survive parsing in order, unchanged
    [
      'two names',
      [{ name: 'workbook.csv' }, { name: 'Renewal' }],
      [{ name: 'workbook.csv' }, { name: 'Renewal' }],
    ],
    // pins: safe names are not rewritten by validation
    [
      'a long plain name',
      [{ name: 'Inbox: quarterly renewal' }],
      [{ name: 'Inbox: quarterly renewal' }],
    ],
  ])('%s parses and survives unchanged', (_name, sources, expected) => {
    const parsed = askEventSchema.parse(completeWith(sources))
    expect(parsed).toMatchObject({ type: 'end', reason: 'complete' })
    expect(parsed.type === 'end' && parsed.reason === 'complete' ? parsed.sources : null).toEqual(
      expected,
    )
  })

  it.each<[string, unknown]>([
    // pins: a blank display name accepted as a source
    ['an empty name', [{ name: '' }]],
    // pins: a whitespace-only display name accepted as a source
    ['a whitespace-only name', [{ name: '   ' }]],
    // pins: a tab/newline-only display name accepted as a source
    ['a whitespace-only name with tabs', [{ name: '\t\n ' }]],
    // pins: extra metadata smuggled alongside the display name
    ['an unknown key on a source', [{ name: 'workbook.csv', path: '/Users/someone/workbook.csv' }]],
    // pins: a source identity alongside the display name
    ['an id on a source', [{ name: 'Renewal', id: 'inbox:1' }]],
    // pins: missing metadata read as "no sources"
    ['a missing list', undefined],
    // pins: null metadata read as "no sources"
    ['a null list', null],
    // pins: a non-array list
    ['a string list', 'workbook.csv'],
    // pins: a bare object instead of a list
    ['a bare name object', { name: 'workbook.csv' }],
  ])('%s fails validation', (_name, sources) => {
    expect(askEventSchema.safeParse(completeWith(sources)).success).toBe(false)
  })

  it('keeps the #39 end fields alongside the sources', () => {
    // pins: source metadata replacing the request id, seq or end reason
    const parsed = askEventSchema.parse({
      ...base,
      seq: 7,
      reason: 'complete',
      sources: [{ name: 'workbook.csv' }],
    })
    expect(parsed).toMatchObject({ requestId, seq: 7, type: 'end', reason: 'complete' })
  })
})

describe('error and cancelled ends: never a source list', () => {
  it.each<[string, unknown]>([
    // pins: sources attached to a failure
    [
      'an error end carrying sources',
      { ...base, reason: 'error', error: { code: 'MODEL_NETWORK', message: 'down' }, sources: [] },
    ],
    // pins: sources attached to a cancellation
    ['a cancelled end carrying sources', { ...base, reason: 'cancelled', sources: [] }],
  ])('%s fails validation', (_name, event) => {
    expect(askEventSchema.safeParse(event).success).toBe(false)
  })

  it.each<[string, unknown]>([
    // pins: a defaulted empty list on a failed answer claiming zero sources
    [
      'an error end',
      { ...base, reason: 'error', error: { code: 'MODEL_NETWORK', message: 'down' } },
    ],
    // pins: a defaulted empty list on a cancelled answer claiming zero sources
    ['a cancelled end', { ...base, reason: 'cancelled' }],
  ])('%s parses without a sources property', (_name, event) => {
    const parsed = askEventSchema.parse(event)
    expect(parsed.type === 'end' && 'sources' in parsed).toBe(false)
  })
})
