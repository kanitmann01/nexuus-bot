// Statement 8 fixtures: a throwaway copy of the packaged app whose version can
// be swapped, and an HTTPS stub feed with two versions. Nothing here touches the
// real installed app: every launch runs from a temp copy and a temp profile.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type Server } from 'node:https'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { createPackageWithOptions, extractAll } from '@electron/asar'
import { packagedExecutablePath } from './packaged-executable'

export interface VersionedApp {
  /** The executable of the throwaway copy. */
  readonly executable: string
  /** Swaps the packaged app's version before the next launch (app.asar replace). */
  activateVersion(version: string): void
  cleanup(): Promise<void>
}

const platformUnpackedName = (name: string): boolean =>
  process.platform === 'darwin' ? name.startsWith('mac') : name.endsWith('-unpacked')

const resourcesAsar = (executable: string): string =>
  process.platform === 'darwin'
    ? resolve(dirname(executable), '..', 'Resources', 'app.asar')
    : resolve(dirname(executable), 'resources', 'app.asar')

/**
 * Copies the packaged app (`pnpm dist:dir` output) to a temp dir and prepares one
 * app.asar per version. The app binary is the real packaged build; only the
 * version string in its package.json differs, which is what the updater and the
 * panel read. The source `dist/` is never modified.
 */
export const prepareVersionedApp = async (versions: readonly string[]): Promise<VersionedApp> => {
  const unpackedName = readdirSync(resolve('dist')).find(platformUnpackedName)
  if (!unpackedName) {
    throw new Error('No unpacked build in dist. Run "pnpm dist:dir" first.')
  }
  const sourceRoot = join(resolve('dist'), unpackedName)
  const work = mkdtempSync(join(tmpdir(), 'nexuus-statement8-'))
  const appRoot = join(work, 'app')
  cpSync(sourceRoot, appRoot, { recursive: true })
  const executable = join(appRoot, relative(sourceRoot, packagedExecutablePath()))
  const asarPath = resourcesAsar(executable)
  const extracted = join(work, 'asar')
  extractAll(asarPath, extracted)
  const variants = join(work, 'versions')
  for (const version of versions) {
    const packageJsonPath = join(extracted, 'package.json')
    const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { version: string }
    packageJson.version = version
    writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`)
    await createPackageWithOptions(extracted, join(variants, `${version}.asar`), {})
  }
  return {
    executable,
    activateVersion: (version) => copyFileSync(join(variants, `${version}.asar`), asarPath),
    // Electron's child processes can hold the copied app after the main process
    // exits. Retry, then leave it to the OS temp cleanup: a cleanup lock is not a
    // statement-8 failure (the assertions and artifacts are already written).
    cleanup: async () => {
      const deadline = Date.now() + 10_000
      for (;;) {
        try {
          rmSync(work, { recursive: true, force: true })
          return
        } catch (error) {
          if (Date.now() > deadline) {
            process.stderr.write(`statement 8 temp dir not removed: ${String(error)}\n`)
            return
          }
          await new Promise((retry) => setTimeout(retry, 500))
        }
      }
    },
  }
}

export interface FeedVersion {
  readonly version: string
  readonly releaseNotes: string
  readonly artifact: Buffer
  readonly artifactName: string
}

export interface StubFeed {
  readonly url: string
  /** Every path the app asked for, in order. */
  readonly requests: readonly string[]
  close(): Promise<void>
}

const sha512 = (data: Buffer): string => createHash('sha512').update(data).digest('base64')

const metadata = (entry: FeedVersion): string =>
  [
    `version: ${entry.version}`,
    'releaseNotes: |-',
    ...entry.releaseNotes.split('\n').map((line) => `  ${line}`),
    'releaseDate: 2026-12-09T00:00:00Z',
    'files:',
    `  - url: ${entry.artifactName}`,
    `    sha512: ${sha512(entry.artifact)}`,
    `    size: ${entry.artifact.length}`,
    `path: ${entry.artifactName}`,
    `sha512: ${sha512(entry.artifact)}`,
    '',
  ].join('\n')

const makeCertificate = (directory: string): { key: Buffer; cert: Buffer } => {
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=127.0.0.1',
    '-addext',
    'subjectAltName=IP:127.0.0.1',
    '-keyout',
    join(directory, 'key.pem'),
    '-out',
    join(directory, 'cert.pem'),
  ])
  return {
    key: readFileSync(join(directory, 'key.pem')),
    cert: readFileSync(join(directory, 'cert.pem')),
  }
}

/**
 * Serves the generic-provider layout the updater asks for:
 * `<feed>/<channel>.yml` for the current release and
 * `<feed>/<version>/<channel>.yml` for a pinned rollback, with each version's
 * artifact next to its metadata. Self-signed HTTPS only, like the #60 verifier.
 */
export const startStubFeed = async (
  latest: FeedVersion,
  previous: FeedVersion,
): Promise<StubFeed> => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-feed-'))
  const { key, cert } = makeCertificate(directory)
  const requests: string[] = []
  const routes = new Map<string, Buffer>()
  const add = (version: FeedVersion, prefix: string) => {
    routes.set(`${prefix}alpha.yml`, Buffer.from(metadata(version)))
    routes.set(`${prefix}alpha-mac.yml`, Buffer.from(metadata(version)))
    routes.set(`${prefix}${version.artifactName}`, version.artifact)
  }
  add(latest, '/')
  add(previous, `/${previous.version}/`)
  const server: Server = createServer({ key, cert }, (request, response) => {
    const path = (request.url ?? '/').split('?')[0] ?? '/'
    requests.push(path)
    const body = routes.get(path)
    if (!body) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { 'content-length': body.length }).end(body)
  })
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
  const port = (server.address() as { port: number }).port
  return {
    url: `https://127.0.0.1:${port}/`,
    requests,
    close: () =>
      new Promise<void>((closed) => {
        server.close(() => closed())
        rmSync(directory, { recursive: true, force: true })
      }),
  }
}
