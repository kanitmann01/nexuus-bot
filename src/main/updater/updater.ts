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
  getFeed(): { configured: boolean; host: string | null }
  check(): Promise<UpdateState>
  download(): Promise<UpdateState>
  install(): void
  getChannel(): UpdateChannel
  setChannel(channel: UpdateChannel): UpdateChannel
}

export interface UpdaterOptions {
  feedUrl: string | undefined
  installSupported?: boolean
  getChannel(): UpdateChannel
  setChannel(channel: UpdateChannel): void
}

const busy = () => new UpdaterError('UPDATE_IN_PROGRESS', 'Update operation in progress')
const wrap = (code: UpdateErrorCode, error: unknown) =>
  new UpdaterError(code, error instanceof Error ? error.message : 'Update operation failed', error)

export const createUpdater = (engine: UpdateEngine, options: UpdaterOptions): Updater => {
  engine.autoDownload = false
  engine.autoInstallOnAppQuit = false
  let state: UpdateState = { status: 'idle', version: null }

  return {
    getState: () => state,
    getFeed: () => {
      try {
        if (!options.feedUrl) return { configured: false, host: null }
        return { configured: true, host: new URL(options.feedUrl).host }
      } catch {
        return { configured: false, host: null }
      }
    },
    getChannel: options.getChannel,
    setChannel: (channel) => {
      if (state.status === 'checking' || state.status === 'downloading') throw busy()
      options.setChannel(channel)
      state = { status: 'idle', version: null }
      return channel
    },
    check: async () => {
      if (state.status === 'checking' || state.status === 'downloading') throw busy()
      if (state.status === 'downloaded') return state
      if (!options.feedUrl)
        throw new UpdaterError('UPDATE_NOT_CONFIGURED', 'Update feed not configured')
      let url: URL
      try {
        url = new URL(options.feedUrl)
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
      const channel = options.getChannel()
      state = { status: 'checking', version: null }
      try {
        engine.allowPrerelease = channel === 'alpha'
        engine.channel = channel === 'alpha' ? 'alpha' : 'latest'
        engine.allowDowngrade = false
        engine.setFeedURL(url.toString())
        const result = await engine.checkForUpdates()
        if (!result) throw new Error('Updater is inactive')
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
        throw wrap('UPDATE_CHECK_FAILED', error)
      }
    },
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
  }
}
