// @vitest-environment node
import { expect, it } from 'vitest'
import { askEventSchema } from './ask'

const base = { requestId: '00000000-0000-4000-8000-000000000040', seq: 0, type: 'end' as const }
const complete = (sources: unknown): unknown => ({ ...base, reason: 'complete', sources })
const error = { code: 'MODEL_NETWORK', message: 'down' }
it.each([
  ['an empty list', [], []],
  ['two names', [{ name: 'a.csv' }, { name: 'b' }], [{ name: 'a.csv' }, { name: 'b' }]],
])('%s survives unchanged', (_name, sources, expected) => {
  const parsed = askEventSchema.parse(complete(sources))
  expect(
    parsed.type === 'end' && parsed.reason === 'complete' ? parsed.sources : undefined,
  ).toEqual(expected)
})
it.each([
  ['a whitespace name', [{ name: '\t\n ' }]],
  ['an unknown key', [{ name: 'workbook.csv', path: '/Users/x/workbook.csv' }]],
  ['a missing list', undefined],
  ['a null list', null],
])('%s fails validation', (_name, sources) => {
  expect(askEventSchema.safeParse(complete(sources)).success).toBe(false)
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
