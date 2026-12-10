import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { globToRegExp, MAX_SOURCE_BYTES, readSource, type SourceContext, windowMs } from './sources'

const NOW = Date.parse('2026-11-15T12:00:00+00:00')

const tempDirs: string[] = []
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-source-'))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const context = (workspace: string, overrides: Partial<SourceContext> = {}): SourceContext => ({
  workspaceDir: workspace,
  dataDir: join(workspace, 'data'),
  now: NOW,
  readGlobs: [],
  ...overrides,
})

const write = (path: string, text: string): string => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
  return path
}

/** A directory link that works unprivileged: a junction on Windows, a dir symlink elsewhere. */
const link = (target: string, path: string): void =>
  symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir')

describe('windowMs', () => {
  it('reads named and compact windows and falls back on a typo', () => {
    expect(windowMs('24h')).toBe(86_400_000)
    expect(windowMs('2d')).toBe(2 * 86_400_000)
    expect(windowMs('weekly')).toBe(7 * 86_400_000)
    expect(windowMs('nonsense')).toBe(86_400_000)
    expect(windowMs('nonsense', 5)).toBe(5)
  })
})

describe('globToRegExp', () => {
  it('matches path segments, a double star across them and a bracket set', () => {
    expect(globToRegExp('/work/*.json').test('/work/a.json')).toBe(true)
    expect(globToRegExp('/work/*.json').test('/work/nested/a.json')).toBe(false)
    expect(globToRegExp('/work/**/*.json').test('/work/nested/a.json')).toBe(true)
    expect(globToRegExp('/work/[ab].json').test('/work/a.json')).toBe(true)
    expect(globToRegExp('/work/[!a].json').test('/work/a.json')).toBe(false)
  })
})

describe('json-watch', () => {
  it('binds an object path, a list field and a scalar', () => {
    const workspace = tempDir()
    write(
      join(workspace, 'doc.json'),
      JSON.stringify({ sales: { total: 42 }, rows: [{ n: 1 }, { n: 2 }, { x: 3 }] }),
    )
    const object = readSource(
      { type: 'json-watch', file: 'doc.json', selector: '$.sales.total' },
      context(workspace),
    )
    expect(object.state).toBe('ok')
    expect(object.bindings.value).toBe(42)

    const list = readSource(
      { type: 'json-watch', file: 'doc.json', selector: '$.rows[*].n' },
      context(workspace),
    )
    expect(list.bindings.value).toBe(3)
    expect(list.bindings.points).toEqual([1, 2])

    const mapping = readSource(
      { type: 'json-watch', file: 'doc.json', selector: '$.sales' },
      context(workspace),
    )
    expect(mapping.bindings.value).toBe(1)
    expect(mapping.bindings.rows).toEqual([{ primary: 'total', secondary: '42', meta: '' }])
  })

  it('reports a missing file, a bad selector and a missing value as blanks', () => {
    const workspace = tempDir()
    write(join(workspace, 'doc.json'), '{"a":1}')
    expect(
      readSource({ type: 'json-watch', file: 'doc.json', selector: '$.b' }, context(workspace)),
    ).toMatchObject({
      state: 'blank',
      reason: 'missing-value',
      bindings: {},
    })
    expect(
      readSource({ type: 'json-watch', file: 'none.json', selector: '$.a' }, context(workspace)),
    ).toMatchObject({
      state: 'blank',
      reason: 'missing-file',
    })
    expect(
      readSource({ type: 'json-watch', file: 'doc.json', selector: 'a.b' }, context(workspace)),
    ).toMatchObject({
      state: 'blank',
      reason: 'bad-schema',
    })
    expect(
      readSource(
        { type: 'json-watch', file: 'doc.json', selector: ['$', '{evil}/x'].join('') },
        context(workspace),
      ),
    ).toMatchObject({
      state: 'blank',
      reason: 'bad-schema',
    })
  })

  it('marks a read stale when the file is older than the window', () => {
    const workspace = tempDir()
    const path = write(join(workspace, 'doc.json'), '{"a":1}')
    const old = new Date(NOW - 2 * 86_400_000)
    utimesSync(path, old, old)
    expect(
      readSource(
        { type: 'json-watch', file: 'doc.json', selector: '$.a', window: '24h' },
        context(workspace),
      ).state,
    ).toBe('stale')
  })

  it('refuses a path outside the workspace and the declared globs', () => {
    const workspace = tempDir()
    const outside = tempDir()
    write(join(outside, 'secret.json'), '{"a":1}')
    expect(
      readSource(
        { type: 'json-watch', file: join(outside, 'secret.json'), selector: '$.a' },
        context(workspace),
      ),
    ).toMatchObject({ state: 'blank', reason: 'permission-denied' })
    const allowed = readSource(
      { type: 'json-watch', file: join(outside, 'secret.json'), selector: '$.a' },
      context(workspace, { readGlobs: [`${outside}/*.json`] }),
    )
    expect(allowed.state).toBe('ok')
  })
})

describe('csv-watch', () => {
  it('aggregates a value column and reports a missing declared column', () => {
    const workspace = tempDir()
    write(join(workspace, 'rows.csv'), 'Region,Booked\nNorth,10\nSouth,5\n')
    const sum = readSource(
      { type: 'csv-watch', file: 'rows.csv', keyColumn: 'Region', valueColumn: 'Booked' },
      context(workspace),
    )
    expect(sum.state).toBe('ok')
    expect(sum.bindings.value).toBe(15)
    expect(sum.bindings.rows).toEqual([
      { primary: 'North', secondary: '10', meta: '' },
      { primary: 'South', secondary: '5', meta: '' },
    ])
    const missing = readSource(
      { type: 'csv-watch', file: 'rows.csv', keyColumn: 'Region', valueColumn: 'Missing' },
      context(workspace),
    )
    expect(missing).toMatchObject({ state: 'blank', reason: 'bad-schema' })
  })
})

describe('markdown-watch', () => {
  it('counts open checkboxes and sets the tone from due dates', () => {
    const workspace = tempDir()
    write(
      join(workspace, 'todo.md'),
      '# Work\n- [ ] overdue due:2026-01-01\n- [x] done\n## Home\n- [ ] today due:2026-11-15\n',
    )
    const all = readSource({ type: 'markdown-watch', file: 'todo.md' }, context(workspace))
    expect(all.bindings.openCount).toBe(2)
    expect(all.bindings.doneCount).toBe(1)
    expect(all.bindings.tone).toBe('attention')
    expect(all.bindings.nextDue).toBe('2026-01-01')

    const home = readSource(
      { type: 'markdown-watch', file: 'todo.md', heading: 'Home' },
      context(workspace),
    )
    expect(home.bindings.openCount).toBe(1)
    expect(home.bindings.tone).toBe('warn')
  })
})

describe('manual-metric', () => {
  it('reads a value, series and delta from the plugin data directory', () => {
    const workspace = tempDir()
    write(
      join(workspace, 'data', 'manual.json'),
      JSON.stringify({
        value: 7,
        unit: 'kg',
        target: 6,
        updatedAt: '2026-11-15T10:00:00Z',
        history: [{ value: 5 }, { value: 7 }],
      }),
    )
    const read = readSource({ type: 'manual-metric' }, context(workspace))
    expect(read.state).toBe('ok')
    expect(read.bindings).toMatchObject({
      value: 7,
      unit: 'kg',
      target: 6,
      delta: 2,
      points: [5, 7],
    })
  })

  it('reports a missing file and a non-numeric value', () => {
    const workspace = tempDir()
    expect(readSource({ type: 'manual-metric' }, context(workspace))).toMatchObject({
      state: 'blank',
      reason: 'missing-file',
    })
    write(join(workspace, 'data', 'manual.json'), '{"value":"nope"}')
    expect(readSource({ type: 'manual-metric' }, context(workspace))).toMatchObject({
      state: 'blank',
      reason: 'bad-value',
    })
  })
})

describe('path containment', () => {
  it('refuses a declared glob that reaches outside through a symlink', () => {
    const workspace = tempDir()
    const outside = tempDir()
    write(join(outside, 'secret.json'), '{"a":1}')
    const linked = join(workspace, 'linked')
    link(outside, linked)
    const read = readSource(
      { type: 'json-watch', file: join(linked, '*.json'), selector: '$.a' },
      context(workspace, { readGlobs: [`${workspace}/**/*.json`] }),
    )
    expect(read).toMatchObject({ state: 'blank', reason: 'permission-denied' })
  })

  it('matches a declared glob through a symlinked prefix against the real path', () => {
    const workspace = tempDir()
    const outside = tempDir()
    write(join(outside, 'doc.json'), '{"a":5}')
    link(outside, join(workspace, 'link'))
    const read = readSource(
      { type: 'json-watch', file: join(workspace, 'link', 'doc.json'), selector: '$.a' },
      context(workspace, { readGlobs: [`${workspace}/link/*.json`] }),
    )
    expect(read.state).toBe('ok')
    expect(read.bindings.value).toBe(5)
  })

  it('still reads a declared glob that really stays inside', () => {
    const workspace = tempDir()
    const nested = join(workspace, 'nested')
    write(join(nested, 'doc.json'), '{"a":7}')
    const read = readSource(
      { type: 'json-watch', file: 'nested/*.json', selector: '$.a' },
      context(workspace),
    )
    expect(read.state).toBe('ok')
    expect(read.bindings.value).toBe(7)
  })

  it('bounds a glob walk through a symlink loop', () => {
    const workspace = tempDir()
    write(join(workspace, 'a.json'), '{"a":1}')
    link(workspace, join(workspace, 'loop'))
    const read = readSource(
      { type: 'json-watch', file: 'loop/**/*.json', selector: '$.a' },
      context(workspace),
    )
    expect(['ok', 'blank']).toContain(read.state)
  })
})

describe('file size cap', () => {
  it('refuses an oversized file instead of reading it', () => {
    const workspace = tempDir()
    const big = write(join(workspace, 'big.json'), '{}')
    truncateSync(big, MAX_SOURCE_BYTES + 1)
    const bigCsv = write(join(workspace, 'big.csv'), 'a,b')
    truncateSync(bigCsv, MAX_SOURCE_BYTES + 1)
    const bigMd = write(join(workspace, 'big.md'), '# x')
    truncateSync(bigMd, MAX_SOURCE_BYTES + 1)
    const bigManual = write(join(workspace, 'data', 'manual.json'), '{}')
    truncateSync(bigManual, MAX_SOURCE_BYTES + 1)
    const ctx = context(workspace)
    expect(
      readSource({ type: 'json-watch', file: 'big.json', selector: '$.a' }, ctx),
    ).toMatchObject({ state: 'blank', reason: 'file-too-large' })
    expect(readSource({ type: 'csv-watch', file: 'big.csv' }, ctx)).toMatchObject({
      state: 'blank',
      reason: 'file-too-large',
    })
    expect(readSource({ type: 'markdown-watch', file: 'big.md' }, ctx)).toMatchObject({
      state: 'blank',
      reason: 'file-too-large',
    })
    expect(readSource({ type: 'manual-metric' }, ctx)).toMatchObject({
      state: 'blank',
      reason: 'file-too-large',
    })
  })
})

describe('readSource', () => {
  it('never throws: an unknown or broken declaration is a blank', () => {
    const workspace = tempDir()
    expect(readSource({ type: 'http-get' }, context(workspace))).toMatchObject({
      state: 'blank',
      reason: 'unknown-source',
    })
    expect(readSource(null, context(workspace))).toMatchObject({
      state: 'blank',
      reason: 'bad-schema',
    })
  })
})
