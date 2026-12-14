import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Shadow-copy reading for the workbook watcher. Excel keeps the live file
 * locked while it is open, so the watcher copies the file into an app-owned
 * temp folder (retrying briefly, as Agent Desk does), parses the copy, and
 * always deletes the copy afterwards. The live file is never parsed.
 */

/** Copy attempts before the watcher reports the source as locked or unreadable. */
export const SHADOW_COPY_ATTEMPTS = 3
/** Spacing between copy attempts, in milliseconds. */
export const SHADOW_COPY_DELAY_MS = 150

const LOCKED_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])

/** True when a filesystem error is the file being held by another app. */
export const isLockedFsError = (error: unknown): boolean =>
  error instanceof Error &&
  'code' in error &&
  typeof error.code === 'string' &&
  LOCKED_CODES.has(error.code)

/** True when a filesystem error is the file not being there. */
export const isMissingFsError = (error: unknown): boolean =>
  error instanceof Error &&
  'code' in error &&
  (error.code === 'ENOENT' || error.code === 'EISDIR' || error.code === 'ENOTDIR')

export interface ShadowCopyDeps {
  readonly copyFn?: ((source: string, dest: string) => void) | undefined
  readonly sleep?: ((ms: number) => Promise<void>) | undefined
  readonly attempts?: number | undefined
  readonly delayMs?: number | undefined
  readonly uniqueSuffix?: (() => string) | undefined
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Copies `source` to `dest`, retrying ONLY lock-class failures
 * (`EPERM`/`EACCES`/`EBUSY`, the file held by Excel) with spacing. Every
 * other error (missing file, ENOSPC, EINVAL, ...) fails fast on the first
 * attempt so the watcher classifies it at once instead of burning the retry
 * budget. The last lock error is rethrown unchanged after the final attempt.
 */
export const copyWithRetries = async (
  source: string,
  dest: string,
  deps: ShadowCopyDeps = {},
): Promise<void> => {
  const copyFn = deps.copyFn ?? ((from: string, to: string) => copyFileSync(from, to))
  const sleep = deps.sleep ?? defaultSleep
  const attempts = Math.max(1, deps.attempts ?? SHADOW_COPY_ATTEMPTS)
  const delayMs = deps.delayMs ?? SHADOW_COPY_DELAY_MS
  let lastError: unknown = null
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      copyFn(source, dest)
      return
    } catch (error) {
      lastError = error
      if (!isLockedFsError(error)) throw error
      if (attempt < attempts) await sleep(delayMs)
    }
  }
  throw lastError
}

/** File-name prefix every shadow copy carries inside the temp folder. */
export const SHADOW_FILE_PREFIX = 'workbook-shadow-'

/**
 * Startup sweep: deletes orphan shadow copies a crashed or killed previous
 * run left in `tempDir`. Bounded and best-effort by construction: only
 * top-level entries carrying the shadow prefix are removed, each removal is
 * individually guarded, and a missing or unreadable directory is a no-op.
 * Files the app did not create are never touched.
 */
export const sweepShadowTempDir = (
  tempDir: string,
  deps: {
    readonly readdirFn?: ((path: string) => readonly string[]) | undefined
    readonly rmFn?: ((path: string) => void) | undefined
  } = {},
): void => {
  const readdirFn = deps.readdirFn ?? ((path: string) => readdirSync(path))
  const rmFn = deps.rmFn ?? ((path: string) => rmSync(path, { force: true }))
  let entries: readonly string[]
  try {
    entries = readdirFn(tempDir)
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.startsWith(SHADOW_FILE_PREFIX)) continue
    try {
      rmFn(join(tempDir, entry))
    } catch {
      // Best effort per file: one stubborn orphan must not stop the sweep.
    }
  }
}

/**
 * Runs `use` over a shadow copy of `source` inside `tempDir`, deleting the
 * copy in a finally block whether the read succeeded, failed, or threw.
 */
export const withShadowCopy = async <T>(
  source: string,
  tempDir: string,
  use: (shadowPath: string) => Promise<T>,
  deps: ShadowCopyDeps = {},
): Promise<T> => {
  mkdirSync(tempDir, { recursive: true })
  const suffix =
    deps.uniqueSuffix?.() ??
    `${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1_000_000_000)}`
  const dest = join(tempDir, `${SHADOW_FILE_PREFIX}${suffix}`)
  try {
    await copyWithRetries(source, dest, deps)
    return await use(dest)
  } finally {
    try {
      rmSync(dest, { force: true })
    } catch {
      // Cleanup is best effort; a leftover temp copy must not fail the poll.
    }
  }
}
