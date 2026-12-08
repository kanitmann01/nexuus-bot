// @vitest-environment node
// stripTypeScriptTypes used below requires Node >= 22.13; CI runs Node 24.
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

const artifact = Buffer.from('synthetic update fixture 0.2.0-alpha.2')

async function exerciseFeed(mismatch: boolean) {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-update-test-'))
  let requests = 0
  const sha = createHash('sha512')
    .update(mismatch ? 'wrong' : artifact)
    .digest('base64')
  const server = createServer((request, response) => {
    requests += 1
    if (/^\/alpha-linux(?:-[a-z0-9]+)?\.yml(?:\?|$)/.test(request.url ?? '')) {
      response.end(
        `version: 0.2.0-alpha.2\nreleaseNotes: Feed notes\nreleaseDate: 2026-12-08T00:00:00Z\nfiles:\n  - url: update.AppImage\n    sha512: ${sha}\n    size: ${artifact.length}\npath: update.AppImage\nsha512: ${sha}\n`,
      )
    } else if (request.url?.startsWith('/update.AppImage')) {
      response.end(artifact)
    } else {
      response.writeHead(404).end()
    }
  })
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test server address')
  writeFileSync(join(directory, 'app-update.yml'), 'updaterCacheDirName: test-cache\n')
  writeFileSync(join(directory, 'old.AppImage'), 'old')
  const source = readFileSync(resolve('src/main/updater/updater.ts'), 'utf8')
  const compiled = stripTypeScriptTypes(source)
  const servicePath = join(directory, 'service.mjs')
  writeFileSync(servicePath, compiled)
  const useXvfb = process.platform === 'linux' && !process.env.DISPLAY
  const executable = electron as unknown as string
  const child = spawn(
    useXvfb ? 'xvfb-run' : executable,
    [
      ...(useXvfb ? ['-a', executable] : []),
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
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    errors += chunk
  })
  try {
    await new Promise<void>((resolveReady, reject) => {
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        output += chunk
        if (output.includes('READY\n')) resolveReady()
      })
      child.on('error', reject)
      child.on('exit', (code) => {
        if (!output.includes('READY\n')) reject(new Error(`Electron exited ${code}: ${errors}`))
      })
    })
    expect(requests).toBe(0)
    child.stdin.write('check\n')
    const [code] = await once(child, 'exit')
    expect(code, errors).toBe(0)
    const result = /^RESULT (.+)$/m.exec(output)
    if (!result?.[1]) throw new Error(`Missing result: ${output} ${errors}`)
    return { result: JSON.parse(result[1]), requests }
  } finally {
    child.kill()
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    rmSync(directory, { recursive: true, force: true })
  }
}

it('checks and downloads from a loopback feed only on explicit request', async () => {
  const { result, requests } = await exerciseFeed(false)
  expect(result).toEqual({
    checked: {
      status: 'available',
      version: '0.2.0-alpha.2',
      releaseNotes: 'Feed notes',
      releaseDate: '2026-12-08T00:00:00.000Z',
    },
    downloaded: {
      status: 'downloaded',
      version: '0.2.0-alpha.2',
      releaseNotes: 'Feed notes',
      releaseDate: '2026-12-08T00:00:00.000Z',
    },
    events: ['update-available', 'update-downloaded'],
  })
  expect(requests).toBeGreaterThanOrEqual(2)
}, 30000)

it('rejects a sha512 mismatch', async () => {
  const { result } = await exerciseFeed(true)
  expect(result.error).toMatch(/sha512|checksum/i)
  expect(result.events).toEqual(['update-available'])
}, 30000)
