// @vitest-environment node
import { expect, it } from 'vitest'
import { askEventSchema } from './ask'

const requestId = '00000000-0000-4000-8000-000000000040'
const base = { requestId, seq: 0, type: 'end' as const }
const complete = (sources: unknown): unknown => ({ ...base, reason: 'complete', sources })
const error = { code: 'MODEL_NETWORK', message: 'down' }
it.each([
  ['an empty list', [], []],
  ['two names', [{ name: 'a.csv' }, { name: 'b' }], [{ name: 'a.csv' }, { name: 'b' }]],
  [
    'a long plain name',
    [{ name: 'Inbox: quarterly renewal' }],
    [{ name: 'Inbox: quarterly renewal' }],
  ],
])('%s survives unchanged', (_name, sources, expected) => {
  const parsed = askEventSchema.parse(complete(sources))
  expect(
    parsed.type === 'end' && parsed.reason === 'complete' ? parsed.sources : undefined,
  ).toEqual(expected)
})
it.each([
  ['an empty name', [{ name: '' }]],
  ['a whitespace name', [{ name: '\t\n ' }]],
  ['an unknown key', [{ name: 'workbook.csv', path: '/Users/x/workbook.csv' }]],
  ['an id on a source', [{ name: 'Renewal', id: 'inbox:1' }]],
  ['a missing list', undefined],
  ['a null list', null],
  ['a string list', 'workbook.csv'],
  ['a bare name object', { name: 'workbook.csv' }],
])('%s fails validation', (_name, sources) => {
  expect(askEventSchema.safeParse(complete(sources)).success).toBe(false)
})
it('keeps the #39 end fields alongside the sources', () => {
  const parsed = askEventSchema.parse({
    ...base,
    seq: 7,
    reason: 'complete',
    sources: [{ name: 'workbook.csv' }],
  })
  expect(parsed).toMatchObject({ requestId, seq: 7, type: 'end', reason: 'complete' })
})
it.each([
  ['error without sources', { ...base, reason: 'error', error }, true],
  ['cancelled without sources', { ...base, reason: 'cancelled' }, true],
  ['error with sources', { ...base, reason: 'error', error, sources: [] }, false],
  ['cancelled with sources', { ...base, reason: 'cancelled', sources: [] }, false],
])('%s is %s', (_name, event, valid) => {
  const parsed = askEventSchema.safeParse(event)
  expect(parsed.success).toBe(valid)
  if (parsed.success) expect('sources' in parsed.data).toBe(false)
})
