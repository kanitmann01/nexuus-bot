// Statement 8 fixtures: a throwaway copy of the packaged app whose version can
// be swapped, and an HTTPS stub feed with two versions. Nothing here touches the
// real installed app: every launch runs from a temp copy and a temp profile.

import {
  copyFileSync,
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { createPackageWithOptions, extractAll } from '@electron/asar'
import { packagedExecutablePath } from './packaged-executable'
import { type HttpsStub, sha512, startHttpsStub } from './update-feed-stub'

export interface VersionedApp {
  /** The executable of the throwaway copy. */
  readonly executable: string
  /** Swaps the packaged app's version before the next launch (app.asar replace). */
  activateVersion(version: string): void
  cleanup(): Promise<void>
}

/**
 * Copies the packaged app (`pnpm dist:dir` output) to a temp dir and prepares one
 * app.asar per version. The app binary is the real packaged build; only the
 * version string in its package.json differs, which is what the updater and the
 * panel read. The source `dist/` is never modified.
 */
export const prepareVersionedApp = async (versions: readonly string[]): Promise<VersionedApp> => {
  const unpackedName = readdirSync(resolve('dist')).find((name) => name.endsWith('-unpacked'))
  if (!unpackedName) {
    throw new Error('No unpacked build in dist. Run "pnpm dist:dir" first.')
  }
  const sourceRoot = join(resolve('dist'), unpackedName)
  // `realpathSync.native` expands Windows 8.3 short names (CI's TEMP contains
  // RUNNER~1). Chromium canonicalizes the file URL it loads, so a short-name
  // `__dirname` would make the renderer's sender URL differ from appFileUrl and
  // every IPC call would be rejected as UNTRUSTED_SENDER.
  const work = realpathSync.native(mkdtempSync(join(tmpdir(), 'nexuus-statement8-')))
  const appRoot = join(work, 'app')
  cpSync(sourceRoot, appRoot, { recursive: true })
  const executable = join(appRoot, relative(sourceRoot, packagedExecutablePath()))
  const asarPath = resolve(dirname(executable), 'resources', 'app.asar')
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

export type StubFeed = HttpsStub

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
  const routes = new Map<string, Buffer>()
  const add = (version: FeedVersion, prefix: string) => {
    routes.set(`${prefix}alpha.yml`, Buffer.from(metadata(version)))
    routes.set(`${prefix}${version.artifactName}`, version.artifact)
  }
  add(latest, '/')
  add(previous, `/${previous.version}/`)
  return startHttpsStub((path) => routes.get(path))
}
