// @vitest-environment node
// The packaged-app guard rejects build-only or excluded packages (lightningcss,
// caniuse-lite, argparse) inside app.asar and app.asar.unpacked, and passes a clean app.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createPackage } from '@electron/asar'
import { afterEach, describe, expect, it } from 'vitest'

const script = resolve('scripts/check-packaged-licenses.mjs')
let root: string
afterEach(() => rmSync(root, { recursive: true, force: true }))

const pack = async (files: Record<string, string>, unpacked: string[] = []) => {
  root = mkdtempSync(join(tmpdir(), 'packaged-lic-'))
  const src = join(root, 'src')
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(src, path, '..'), { recursive: true })
    writeFileSync(join(src, path), text)
  }
  const archive = join(root, 'app.asar')
  await createPackage(src, archive)
  for (const path of unpacked) {
    mkdirSync(join(`${archive}.unpacked`, path, '..'), { recursive: true })
    writeFileSync(join(`${archive}.unpacked`, path), 'x')
  }
  return spawnSync(process.execPath, [script, archive], { encoding: 'utf8' })
}

describe('packaged licence guard', () => {
  it('passes a clean app', async () => {
    const run = await pack({ 'node_modules/js-yaml/index.js': 'x', 'out/main.js': 'x' })
    expect(run.status).toBe(0)
  })

  it.each(['argparse', 'lightningcss', 'caniuse-lite'])(
    'rejects %s inside app.asar',
    async (name) => {
      const run = await pack({ [`node_modules/${name}/package.json`]: '{}' })
      expect(run.status).toBe(1)
      expect(run.stderr).toContain(name)
    },
  )

  it('rejects argparse in app.asar.unpacked', async () => {
    const run = await pack({ 'out/main.js': 'x' }, ['node_modules/argparse/argparse.js'])
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('argparse')
  })
})
