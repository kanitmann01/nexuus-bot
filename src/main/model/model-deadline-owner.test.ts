// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '..', '..', '..')
const MAIN = join(ROOT, 'src', 'main')
const MARKERS = [
  '15_000',
  '120_000',
  'did not answer within 15 seconds',
  '120-second overall limit',
]
it('has exactly one deadline owner, the neutral deadline module', () => {
  const owners = (readdirSync(MAIN, { recursive: true }) as string[])
    .filter((entry) => entry.endsWith('.ts') && !entry.includes('.test.'))
    .map((entry) => ({ entry, text: readFileSync(join(MAIN, entry), 'utf8') }))
    .filter(({ text }) => MARKERS.some((marker) => text.includes(marker)))
    .map(({ entry }) => relative(ROOT, join(MAIN, entry)))
  expect(owners).toEqual([join('src', 'main', 'deadlines.ts')])
})
