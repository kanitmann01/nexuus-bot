// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { diffCanonical } from './diff.ts'

const text = (...lines: string[]): string => lines.join('\n')

describe('diffCanonical', () => {
  it('reports nothing for equal documents', () => {
    expect(diffCanonical('{\n  "a": 1\n}', '{\n  "a": 1\n}')).toEqual([])
  })

  it('names the smallest path of a changed scalar', () => {
    const expected = text(
      '{',
      '  "value": {',
      '    "meta": {',
      '      "score": 7',
      '    }',
      '  }',
      '}',
    )
    const actual = text(
      '{',
      '  "value": {',
      '    "meta": {',
      '      "score": 8',
      '    }',
      '  }',
      '}',
    )
    expect(diffCanonical(expected, actual)).toEqual([
      { path: '$.value.meta.score', expected: '7', actual: '8' },
    ])
  })

  it('compares big integers by their exact text, not a rounded double', () => {
    const expected = '{\n  "value": 9007199254740993\n}'
    const actual = '{\n  "value": 9007199254740993\n}'
    expect(diffCanonical(expected, actual)).toEqual([])

    const rounded = '{\n  "value": 9007199254740992\n}'
    expect(diffCanonical(expected, rounded)).toEqual([
      { path: '$.value', expected: '9007199254740993', actual: '9007199254740992' },
    ])
  })

  it('reports missing, extra and shortened arrays element by element', () => {
    expect(diffCanonical('[1, 2, 3]', '[1, 2]')).toEqual([
      { path: '$[2]', expected: '3', actual: 'missing' },
    ])
    expect(diffCanonical('[1]', '[1, 2]')).toEqual([
      { path: '$[1]', expected: 'missing', actual: '2' },
    ])
    expect(diffCanonical('{\n  "a": 1\n}', '{\n  "b": 1\n}')).toEqual([
      { path: '$.a', expected: '1', actual: 'missing' },
      { path: '$.b', expected: 'missing', actual: '1' },
    ])
  })

  it('stops at a value whose kind changed', () => {
    expect(diffCanonical('{\n  "a": {\n    "b": 1\n  }\n}', '{\n  "a": [\n    1\n  ]\n}')).toEqual([
      { path: '$.a', expected: 'object{b}', actual: 'array[1]' },
    ])
  })
})
