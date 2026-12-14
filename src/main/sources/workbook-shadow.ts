import { copyFileSync, mkdirSync, rmSync } from 'node:fs'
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
 * Copies `source` to `dest`, retrying locked or busy failures with spacing.
 * Missing-file errors are not retried: waiting cannot bring a deleted file
 * back inside one poll. The last error is rethrown unchanged.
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
      if (isMissingFsError(error)) throw error
      if (attempt < attempts) await sleep(delayMs)
    }
  }
  throw lastError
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
  const dest = join(tempDir, `workbook-shadow-${suffix}`)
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
