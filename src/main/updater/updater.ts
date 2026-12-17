import type { UpdateChannel } from '../../shared/ipc-contract'

export type UpdateErrorCode =
  | 'UPDATE_NOT_CONFIGURED'
  | 'UPDATE_FEED_INSECURE'
  | 'UPDATE_IN_PROGRESS'
  | 'NO_UPDATE_AVAILABLE'
  | 'NO_UPDATE_DOWNLOADED'
  | 'UPDATE_CHECK_FAILED'
  | 'UPDATE_DOWNLOAD_FAILED'
  | 'UPDATE_INSTALL_UNSUPPORTED'
  | 'NO_ROLLBACK_AVAILABLE'
  | 'ROLLBACK_FAILED'

export class UpdaterError extends Error {
  readonly code: UpdateErrorCode
  constructor(code: UpdateErrorCode, message: string, cause?: unknown) {
    super(message, { cause })
    this.code = code
  }
}

type ReleaseInfo = { releaseNotes?: string; releaseDate?: string }
export type UpdateState =
  | { status: 'idle' | 'checking' | 'not-available'; version: null }
  | ({ status: 'available' | 'downloading' | 'downloaded'; version: string } & ReleaseInfo)

export const normalizeReleaseNotes = (value: unknown): string | undefined => {
  let notes: string | undefined
  if (typeof value === 'string') notes = value
  else if (Array.isArray(value)) {
    notes = value
      .flatMap((item: unknown) => {
        if (!item || typeof item !== 'object') return []
        const entry = item as { version?: unknown; note?: unknown }
        if (typeof entry.note !== 'string' || !entry.note.trim()) return []
        return [
          typeof entry.version === 'string' && entry.version
            ? `${entry.version}: ${entry.note}`
            : entry.note,
        ]
      })
      .join('\n\n')
  }
  if (!notes?.trim()) return undefined
  return notes.length > 4000 ? `${notes.slice(0, 3999)}…` : notes
}

export const normalizeReleaseDate = (value: unknown): string | undefined => {
  const time =
    value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined
}

/** Small adapter around the electron-updater methods used by the app. */
export interface UpdateEngine {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  allowPrerelease: boolean
  channel?: string | null
  allowDowngrade?: boolean
  setFeedURL(url: string): void
  checkForUpdates(): Promise<{
    isUpdateAvailable: boolean
    updateInfo: { version: string; releaseNotes?: unknown; releaseDate?: unknown }
  } | null>
  downloadUpdate(): Promise<string[]>
  quitAndInstall(): void
}

export interface Updater {
  getState(): UpdateState
  getFeed(): {
    configured: boolean
    host: string | null
    previousVersion?: string
    installSupported?: boolean
  }
  check(): Promise<UpdateState>
  download(): Promise<UpdateState>
  install(): void
  rollback(): Promise<UpdateState>
  getChannel(): UpdateChannel
  setChannel(channel: UpdateChannel): UpdateChannel
}

export interface UpdaterOptions {
  /** A fixed generic feed, kept for tests and the explicit env override. */
  feedUrl?: string | undefined
  /**
   * Discovers a release feed URL for a channel, or for one pinned rollback
   * version. The resolver may contact its provider; the updater still enforces
   * HTTPS on the URL it returns.
   */
  resolveFeed?:
    | ((channel: UpdateChannel, version?: string) => Promise<string | undefined>)
    | undefined
  /** Host shown before contact for a resolver-backed feed. */
  feedHost?: string | undefined
  installSupported?: boolean
  getChannel(): UpdateChannel
  setChannel(channel: UpdateChannel): void
  /** The recorded previous working version, or null when there is none. */
  getPreviousVersion?(): string | null
}

/** Strict semver shape: no path separators, no empty or dot-only segments. */
const VERSION_SHAPE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const safeVersion = (value: string | null): string | null =>
  value && VERSION_SHAPE.test(value) ? value : null

/**
 * Pins a feed to one version so a rollback can fetch that version's metadata and
 * artifact from the same server with `allowDowngrade` on. The release layout is
 * `<feed>/<version>/<channel>.yml` next to the artifacts it names.
 */
export const versionedFeedUrl = (feedUrl: string, version: string): string => {
  if (!safeVersion(version))
    throw new UpdaterError('NO_ROLLBACK_AVAILABLE', 'No previous working version is recorded')
  const url = new URL(feedUrl)
  const base = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`
  url.pathname = `${base}${encodeURIComponent(version)}/`
  return url.toString()
}

const busy = () => new UpdaterError('UPDATE_IN_PROGRESS', 'Update operation in progress')
const wrap = (code: UpdateErrorCode, error: unknown) =>
  new UpdaterError(code, error instanceof Error ? error.message : 'Update operation failed', error)

export const createUpdater = (engine: UpdateEngine, options: UpdaterOptions): Updater => {
  engine.autoDownload = false
  engine.autoInstallOnAppQuit = false
  let state: UpdateState = { status: 'idle', version: null }
  const usesResolver = options.feedUrl === undefined && options.resolveFeed !== undefined
  const check = async (
    expectedVersion: string | null = null,
    onEngineChange?: () => void,
  ): Promise<UpdateState> => {
    if (state.status === 'checking' || state.status === 'downloading') throw busy()
    if (state.status === 'downloaded') return state
    const channel = options.getChannel()
    state = { status: 'checking', version: null }
    try {
      const feedUrl = usesResolver
        ? await options.resolveFeed?.(channel, expectedVersion ?? undefined)
        : expectedVersion && options.feedUrl
          ? versionedFeedUrl(options.feedUrl, expectedVersion)
          : options.feedUrl
      if (!feedUrl) throw new UpdaterError('UPDATE_NOT_CONFIGURED', 'Update feed not configured')
      let url: URL
      try {
        url = new URL(feedUrl)
      } catch {
        throw new UpdaterError(
          'UPDATE_FEED_INSECURE',
          'Update feed must be HTTPS without credentials',
        )
      }
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.href.includes('?') ||
        url.href.includes('#')
      )
        throw new UpdaterError(
          'UPDATE_FEED_INSECURE',
          'Update feed must be HTTPS without credentials',
        )
      onEngineChange?.()
      engine.allowPrerelease = channel === 'alpha'
      engine.channel = channel === 'alpha' ? 'alpha' : 'latest'
      engine.allowDowngrade = expectedVersion !== null
      engine.setFeedURL(url.toString())
      const result = await engine.checkForUpdates()
      if (!result) throw new Error('Updater is inactive')
      if (expectedVersion !== null && result.updateInfo.version !== expectedVersion)
        throw new UpdaterError(
          'ROLLBACK_FAILED',
          'The rollback feed did not provide the recorded previous version',
        )
      const isPrerelease = result.updateInfo.version.split('+')[0]?.includes('-') ?? false
      const releaseNotes = normalizeReleaseNotes(result.updateInfo.releaseNotes)
      const releaseDate = normalizeReleaseDate(result.updateInfo.releaseDate)
      state =
        result.isUpdateAvailable && (channel === 'alpha' || !isPrerelease)
          ? {
              status: 'available',
              version: result.updateInfo.version,
              ...(releaseNotes === undefined ? {} : { releaseNotes }),
              ...(releaseDate === undefined ? {} : { releaseDate }),
            }
          : { status: 'not-available', version: null }
      return state
    } catch (error) {
      state = { status: 'idle', version: null }
      if (error instanceof UpdaterError) throw error
      throw wrap('UPDATE_CHECK_FAILED', error)
    }
  }
  const api: Updater = {
    getState: () => state,
    getFeed: () => {
      const previousVersion = safeVersion(options.getPreviousVersion?.() ?? null)
      const recorded = {
        ...(previousVersion ? { previousVersion } : {}),
        ...(options.installSupported === undefined
          ? {}
          : { installSupported: options.installSupported }),
      }
      if (usesResolver) {
        return { configured: true, host: options.feedHost ?? 'github.com', ...recorded }
      }
      try {
        if (!options.feedUrl) return { configured: false, host: null, ...recorded }
        return { configured: true, host: new URL(options.feedUrl).host, ...recorded }
      } catch {
        return { configured: false, host: null, ...recorded }
      }
    },
    getChannel: options.getChannel,
    setChannel: (channel) => {
      if (state.status === 'checking' || state.status === 'downloading') throw busy()
      options.setChannel(channel)
      state = { status: 'idle', version: null }
      return channel
    },
    check: () => check(),
    download: async () => {
      if (state.status === 'checking' || state.status === 'downloading') throw busy()
      if (state.status !== 'available')
        throw new UpdaterError('NO_UPDATE_AVAILABLE', 'No update available')
      const available = state
      state = { ...available, status: 'downloading' }
      try {
        await engine.downloadUpdate()
        state = { ...available, status: 'downloaded' }
        return state
      } catch (error) {
        state = available
        throw wrap('UPDATE_DOWNLOAD_FAILED', error)
      }
    },
    install: () => {
      if (state.status !== 'downloaded')
        throw new UpdaterError('NO_UPDATE_DOWNLOADED', 'No update downloaded')
      if (!(options.installSupported ?? true))
        throw new UpdaterError('UPDATE_INSTALL_UNSUPPORTED', 'Installing updates is unsupported')
      engine.quitAndInstall()
      state = { status: 'idle', version: null }
    },
    rollback: async () => {
      const previous = safeVersion(options.getPreviousVersion?.() ?? null)
      if (!previous)
        throw new UpdaterError('NO_ROLLBACK_AVAILABLE', 'No previous working version is recorded')
      if (state.status === 'checking' || state.status === 'downloading') throw busy()
      if (!(options.installSupported ?? true))
        throw new UpdaterError('UPDATE_INSTALL_UNSUPPORTED', 'Installing updates is unsupported')
      let recoveryState = state
      state = { status: 'idle', version: null }
      try {
        await check(previous, () => {
          // Once the engine is repointed, neither its cached candidate nor its
          // downloaded artifact can be assumed to belong to the prior offer.
          if (recoveryState.status === 'available' || recoveryState.status === 'downloaded')
            recoveryState = { status: 'idle', version: null }
        })
        await api.download()
        api.install()
        return state
      } catch (error) {
        state = recoveryState
        if (error instanceof UpdaterError) throw error
        throw wrap('ROLLBACK_FAILED', error)
      } finally {
        engine.allowDowngrade = false
      }
    },
  }
  return api
}
