// @vitest-environment node
// Verifier recheck for #59: Chromium switches such as --no-sandbox stay in process.argv inside
// Electron, so the feed-test runner must not depend on a fixed argv offset. CI on Linux passes
// --no-sandbox before the script path; this reproduces that launch on every platform.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import electron from 'electron'
import { expect, it } from 'vitest'

it('runner reaches READY when a Chromium switch precedes the script path', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-runner-args-'))
  writeFileSync(join(directory, 'app-update.yml'), 'updaterCacheDirName: test-cache\n')
  writeFileSync(join(directory, 'old.AppImage'), 'old')
  const servicePath = join(directory, 'service.mjs')
  writeFileSync(servicePath, 'export const createUpdater = () => ({})\n')
  const exe = electron as unknown as string
  const useXvfb = process.platform === 'linux' && !process.env.DISPLAY
  const child = spawn(
    useXvfb ? 'xvfb-run' : exe,
    [
      ...(useXvfb ? ['-a', exe] : []),
      '--no-sandbox',
      resolve('src/main/updater/fixtures/updater-runner.cjs'),
      'http://127.0.0.1:1/',
      directory,
      servicePath,
    ],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined }, stdio: ['pipe', 'pipe', 'pipe'] },
  )
  let output = ''
  let errors = ''
  child.stderr.setEncoding('utf8').on('data', (c: string) => {
    errors += c
  })
  try {
    await new Promise<void>((ok, bad) => {
      const timer = setTimeout(
        () => bad(new Error(`no READY in 15s: ${errors.slice(-800)}`)),
        15000,
      )
      child.stdout.setEncoding('utf8').on('data', (c: string) => {
        output += c
        if (output.includes('READY\n')) {
          clearTimeout(timer)
          ok()
        }
      })
      child.on('error', bad)
    })
    expect(output).toContain('READY')
  } finally {
    child.kill()
    rmSync(directory, { recursive: true, force: true })
  }
}, 30000)
