// @vitest-environment node
// Verifier tests for #59: drive the REAL electron-updater (via the test-only fixture runner)
// against a loopback feed with variants the builder's tests do not cover.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import electron from 'electron'
import { expect, it } from 'vitest'

const good = Buffer.from('synthetic update fixture 0.2.0-alpha.2')

interface Variant {
  feedVersion: string
  served: Buffer
  advertisedSha: Buffer
}

async function run(variant: Variant) {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-verifier-'))
  const requested: string[] = []
  const sha = createHash('sha512').update(variant.advertisedSha).digest('base64')
  const server = createServer((request, response) => {
    requested.push(request.url ?? '')
    if (/^\/alpha-linux(?:-[a-z0-9]+)?\.yml/.test(request.url ?? '')) {
      response.end(
        `version: ${variant.feedVersion}\nfiles:\n  - url: update.AppImage\n    sha512: ${sha}\n    size: ${variant.advertisedSha.length}\npath: update.AppImage\nsha512: ${sha}\n`,
      )
    } else if (request.url?.startsWith('/update.AppImage')) {
      response.end(variant.served)
    } else {
      response.writeHead(404).end()
    }
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no address')
  writeFileSync(join(directory, 'app-update.yml'), 'updaterCacheDirName: test-cache\n')
  writeFileSync(join(directory, 'old.AppImage'), 'old')
  const servicePath = join(directory, 'service.mjs')
  writeFileSync(
    servicePath,
    stripTypeScriptTypes(readFileSync(resolve('src/main/updater/updater.ts'), 'utf8')),
  )
  const useXvfb = process.platform === 'linux' && !process.env.DISPLAY
  const exe = electron as unknown as string
  const child = spawn(
    useXvfb ? 'xvfb-run' : exe,
    [
      ...(useXvfb ? ['-a', exe] : []),
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
      resolve('src/main/updater/fixtures/updater-runner.cjs'),
      `http://127.0.0.1:${address.port}/`,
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
      child.stdout.setEncoding('utf8').on('data', (c: string) => {
        output += c
        if (output.includes('READY\n')) ok()
      })
      child.on('error', bad)
      child.on('exit', () => {
        if (!output.includes('READY\n')) bad(new Error(`exited early: ${errors}`))
      })
    })
    expect(requested).toEqual([]) // nothing contacted before the explicit check
    child.stdin.write('go\n')
    await once(child, 'exit')
    const match = /^RESULT (.+)$/m.exec(output)
    if (!match?.[1]) throw new Error(`no result: ${output} ${errors}`)
    return { result: JSON.parse(match[1]), requested }
  } finally {
    child.kill()
    await new Promise<void>((r) => server.close(() => r()))
    rmSync(directory, { recursive: true, force: true })
  }
}

it('rejects tampered artifact bytes whose feed sha512 is for the good file, no update-downloaded', async () => {
  const { result } = await run({
    feedVersion: '0.2.0-alpha.2',
    served: Buffer.from('synthetic update fixture 0.2.0-alpha.X'), // same length, different bytes
    advertisedSha: good,
  })
  expect(result.error).toMatch(/sha512/i)
  expect(result.events).toEqual(['update-available'])
  expect(result.downloaded).toBeUndefined()
}, 30000)

it('does not download when the feed version equals the installed 0.2.0-alpha.1', async () => {
  const { result, requested } = await run({
    feedVersion: '0.2.0-alpha.1',
    served: good,
    advertisedSha: good,
  })
  // check succeeds as not-available; download() then refuses because nothing is available
  expect(result.events).toEqual([])
  expect(requested.some((u) => u.startsWith('/update.AppImage'))).toBe(false)
}, 30000)
