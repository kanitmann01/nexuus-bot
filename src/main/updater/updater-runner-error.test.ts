// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

it('reports missing runner arguments clearly', () => {
  const result = spawnSync(
    process.execPath,
    [resolve('src/main/updater/fixtures/updater-runner.cjs')],
    {
      encoding: 'utf8',
    },
  )
  expect(result.status).toBe(1)
  expect(result.stderr).toContain(
    'updater-runner requires feed URL, directory, and service path arguments',
  )
})
