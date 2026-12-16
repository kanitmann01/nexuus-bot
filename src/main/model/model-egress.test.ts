// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { expect, it } from 'vitest'

const main = resolve('src/main')
// model-settings.ts is where the global fetch is bound into the ledgered client.
const modelEgress = ['model/model-client.ts', 'model/model-settings.ts', 'model/model-stream.ts']
// The updater's feed traffic is not model traffic: the GitHub release resolver
// reads the fixed public repository, and the runner is a test-only fixture.
const nonModelFixtures = new Set([
  'updater/fixtures/updater-runner.cjs',
  'updater/github-releases.ts',
])

const sources = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return sources(path)
    if (!entry.isFile() || !/\.[cm]?[jt]sx?$/.test(entry.name)) return []
    if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) return []
    return [path]
  })

// Conservatively flag common network APIs and imports, not just direct fetch calls.
// This is a source guard rather than a proof against dynamically disguised egress.
const egressPatterns = [
  /\bfetch\s*\(/,
  /\[\s*['"]fetch['"]\s*\]\s*\(/,
  // fetch passed or aliased by reference: `?? fetch,` / `const f = fetch`.
  /(?:=|\?\?|\|\||[(,:])\s*(?:globalThis\.|window\.)?fetch\s*(?:[,;)}]|$)/m,
  /\bnet\s*\.\s*request\s*\(/,
  /\b(?:WebSocket|XMLHttpRequest)\s*\(/,
  /['"](?:node:)?(?:http|https|http2|net|tls|dgram|undici|axios|got)(?:\/[^'"]*)?['"]/,
]

it('keeps model egress confined to the ledgered model modules', () => {
  const actual = sources(main)
    .filter((path) => !nonModelFixtures.has(relative(main, path).split(sep).join('/')))
    .filter((path) => {
      const source = readFileSync(path, 'utf8')
      return egressPatterns.some((pattern) => pattern.test(source))
    })
    .map((path) => relative(main, path).split(sep).join('/'))
    .sort()
  const unexpected = actual.filter((path) => !modelEgress.includes(path))
  expect(
    unexpected,
    `Unexpected network egress in ${unexpected.join(', ')}; route model calls through the ledgered model client or explicitly document a non-model exception.`,
  ).toEqual([])
  expect(actual).toEqual(modelEgress)
})
