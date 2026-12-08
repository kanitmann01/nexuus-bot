import type { UpdateChannel } from '../../shared/ipc-contract'
export type UpdateState =
  | { status: 'idle' | 'checking' | 'not-available'; version: null }
  | { status: 'available' | 'downloading' | 'downloaded'; version: string }

/** Small adapter around the electron-updater methods used by the app. */
export interface UpdateEngine {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  allowPrerelease: boolean
  channel?: string | null
  allowDowngrade?: boolean
  setFeedURL(url: string): void
  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string } } | null>
  downloadUpdate(): Promise<string[]>
  quitAndInstall(): void
}

export interface Updater {
  getState(): UpdateState
  check(): Promise<UpdateState>
  download(): Promise<UpdateState>
  install(): void
  getChannel(): UpdateChannel
  setChannel(channel: UpdateChannel): UpdateChannel
}

export interface UpdaterOptions {
  feedUrl: string | undefined
  getChannel(): UpdateChannel
  setChannel(channel: UpdateChannel): void
}

export const createUpdater = (engine: UpdateEngine, options: UpdaterOptions): Updater => {
  engine.autoDownload = false
  engine.autoInstallOnAppQuit = false
  let state: UpdateState = { status: 'idle', version: null }

  return {
    getState: () => state,
    getChannel: options.getChannel,
    setChannel: (channel) => {
      if (state.status === 'checking' || state.status === 'downloading')
        throw new Error('Update operation in progress')
      options.setChannel(channel)
      state = { status: 'idle', version: null }
      return channel
    },
    check: async () => {
      if (state.status === 'checking' || state.status === 'downloading')
        throw new Error('Update operation in progress')
      const url = new URL(options.feedUrl ?? '')
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
        throw new Error('Update feed must be HTTPS without credentials')
      state = { status: 'checking', version: null }
      try {
        const channel = options.getChannel()
        engine.allowPrerelease = channel === 'alpha'
        engine.channel = channel === 'alpha' ? 'alpha' : 'latest'
        engine.allowDowngrade = false
        engine.setFeedURL(url.toString())
        const result = await engine.checkForUpdates()
        if (!result) throw new Error('Updater is inactive')
        // Generic feeds do not honor allowPrerelease themselves.
        const isPrerelease = result.updateInfo.version.split('+')[0]?.includes('-') ?? false
        state =
          result.isUpdateAvailable && (channel === 'alpha' || !isPrerelease)
            ? { status: 'available', version: result.updateInfo.version }
            : { status: 'not-available', version: null }
        return state
      } catch (error) {
        state = { status: 'idle', version: null }
        throw error
      }
    },
    download: async () => {
      if (state.status !== 'available') throw new Error('No update available')
      const version = state.version
      state = { status: 'downloading', version }
      try {
        await engine.downloadUpdate()
        state = { status: 'downloaded', version }
        return state
      } catch (error) {
        state = { status: 'available', version }
        throw error
      }
    },
    install: () => {
      if (state.status !== 'downloaded') throw new Error('No update downloaded')
      engine.quitAndInstall()
      state = { status: 'idle', version: null }
    },
  }
}
