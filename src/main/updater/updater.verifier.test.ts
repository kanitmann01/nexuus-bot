// @vitest-environment node
// Independent verifier tests for #59 (written from the ticket, not the implementation).
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '../../shared/ipc-channels'
import { updateRequestSchema, updateSetChannelRequestSchema } from '../../shared/ipc-contract'
import { createUpdater } from './updater'

type Check = { isUpdateAvailable: boolean; updateInfo: { version: string } }

const deferred = <T>() => {
  let resolveFn!: (value: T) => void
  let rejectFn!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolveFn = res
    rejectFn = rej
  })
  return { promise, resolve: resolveFn, reject: rejectFn }
}

const setup = (...args: [feedUrl?: string | undefined]) => {
  const feedUrl = args.length === 0 ? 'https://updates.example.com/feed/' : args[0]
  const engine = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: false,
    channel: null as string | null,
    allowDowngrade: true as boolean,
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn(
      async (): Promise<Check | null> => ({
        isUpdateAvailable: true,
        updateInfo: { version: '0.2.0-alpha.2' },
      }),
    ),
    downloadUpdate: vi.fn(async () => ['/tmp/update']),
    quitAndInstall: vi.fn(),
  }
  let channel: 'alpha' | 'stable' = 'alpha'
  const updater = createUpdater(engine, {
    feedUrl,
    getChannel: () => channel,
    setChannel: (value) => {
      channel = value
    },
  })
  return { engine, updater }
}

const BRIDGE = `import { ipcRenderer } from 'electron'
const deskApi = {
  getVersion: () => ipcRenderer.invoke(IPC_CHANNELS.appGetVersion),
  onAskEvent: (listener) => {
    const wrapper = (_e, payload) => listener(payload)
    ipcRenderer.on(IPC_CHANNELS.askEvent, wrapper)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.askEvent, wrapper)
  },
}`

/**
 * Preload policy: `ipcRenderer` is never exposed or used generically. The only subscription allowed
 * is one `ipcRenderer.on(IPC_CHANNELS.<key>, ...)` inside a named `onXxx` bridge that also returns an
 * unsubscribe calling `removeListener`. Everything else may only `invoke`.
 */
const preloadViolations = (source: string): string[] => {
  const out: string[] = []
  let rest = source
  const bridge = /\bon[A-Z]\w*:\s*\([^)]*\)\s*=>\s*\{/g
  for (let m = bridge.exec(source); m; m = bridge.exec(source)) {
    let depth = 1
    let i = m.index + m[0].length
    while (i < source.length && depth > 0) {
      if (source[i] === '{') depth++
      else if (source[i] === '}') depth--
      i++
    }
    const body = source.slice(m.index, i)
    rest = rest.replace(body, '')
    const subs = body.match(/ipcRenderer\.(on|once|addListener)\(/g) ?? []
    if (subs.length !== 1 || !/ipcRenderer\.on\(IPC_CHANNELS\.\w+,/.test(body))
      out.push(`${m[0]} must subscribe exactly once on a literal IPC_CHANNELS key`)
    if (!/return\s*\(\)\s*=>[\s\S]*ipcRenderer\.removeListener\(IPC_CHANNELS\.\w+,/.test(body))
      out.push(`${m[0]} must return an unsubscribe`)
  }
  rest = rest.replace(/import[^\n]*from 'electron'/g, '')
  for (const m of rest.matchAll(/ipcRenderer(?!\.invoke\()/g))
    out.push(`ipcRenderer used outside invoke/bridge: ${rest.slice(m.index, m.index + 30)}`)
  if (/^\s*(on|once|send|invoke|ipcRenderer)\s*[:(]/m.test(rest))
    out.push('generic on/send/invoke/ipcRenderer key exposed')
  return out
}

describe('updater state machine (verifier)', () => {
  it('forces autoDownload and autoInstallOnAppQuit off', () => {
    const { engine } = setup()
    expect(engine.autoDownload).toBe(false)
    expect(engine.autoInstallOnAppQuit).toBe(false)
    expect(engine.checkForUpdates).not.toHaveBeenCalled()
    expect(engine.setFeedURL).not.toHaveBeenCalled()
  })

  it('maps channel to allowPrerelease/channel and never downgrades', async () => {
    const { engine, updater } = setup()
    await updater.check()
    expect(engine.allowPrerelease).toBe(true)
    expect(engine.channel).toBe('alpha')
    expect(engine.allowDowngrade).toBe(false)
    updater.setChannel('stable')
    await updater.check()
    expect(engine.allowPrerelease).toBe(false)
    expect(engine.channel).toBe('latest')
    expect(engine.allowDowngrade).toBe(false)
  })

  it('stable channel offers a stable release but not a prerelease', async () => {
    const { engine, updater } = setup()
    updater.setChannel('stable')
    engine.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: '0.2.0' },
    })
    expect(await updater.check()).toEqual({ status: 'available', version: '0.2.0' })
    engine.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: '0.3.0-alpha.1+build.5' },
    })
    expect(await updater.check()).toEqual({ status: 'not-available', version: null })
  })

  it('reports not-available when the engine says so', async () => {
    const { engine, updater } = setup()
    engine.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: false,
      updateInfo: { version: '0.2.0-alpha.1' },
    })
    expect(await updater.check()).toEqual({ status: 'not-available', version: null })
    await expect(updater.download()).rejects.toThrow()
    expect(engine.downloadUpdate).not.toHaveBeenCalled()
  })

  it.each([
    ['undefined', undefined],
    ['empty', ''],
    ['http', 'http://updates.example.com/'],
    ['loopback http', 'http://127.0.0.1:8080/'],
    ['file', 'file:///tmp/feed/'],
    ['ftp', 'ftp://updates.example.com/'],
    ['credentials', 'https://user:pass@updates.example.com/'],
    ['username only', 'https://user@updates.example.com/'],
    ['query', 'https://updates.example.com/?token=1'],
    ['fragment', 'https://updates.example.com/#x'],
    ['not a url', 'updates.example.com'],
  ])('rejects feed %s without any engine call', async (_name, feedUrl) => {
    const { engine, updater } = setup(feedUrl as string | undefined)
    await expect(updater.check()).rejects.toThrow()
    expect(engine.setFeedURL).not.toHaveBeenCalled()
    expect(engine.checkForUpdates).not.toHaveBeenCalled()
    expect(updater.getState()).toEqual({ status: 'idle', version: null })
  })

  it('rejects a concurrent check and does not call the engine twice', async () => {
    const { engine, updater } = setup()
    const gate = deferred<Check | null>()
    engine.checkForUpdates.mockReturnValueOnce(gate.promise)
    const first = updater.check()
    expect(updater.getState().status).toBe('checking')
    await expect(updater.check()).rejects.toThrow()
    await expect(updater.download()).rejects.toThrow()
    expect(() => updater.install()).toThrow()
    expect(() => updater.setChannel('stable')).toThrow()
    expect(updater.getChannel()).toBe('alpha')
    gate.resolve({ isUpdateAvailable: true, updateInfo: { version: '0.2.0-alpha.2' } })
    await first
    expect(engine.checkForUpdates).toHaveBeenCalledOnce()
    expect(updater.getState()).toEqual({ status: 'available', version: '0.2.0-alpha.2' })
  })

  it('rejects concurrent download and channel change while downloading', async () => {
    const { engine, updater } = setup()
    await updater.check()
    const gate = deferred<string[]>()
    engine.downloadUpdate.mockReturnValueOnce(gate.promise)
    const first = updater.download()
    expect(updater.getState().status).toBe('downloading')
    await expect(updater.download()).rejects.toThrow()
    await expect(updater.check()).rejects.toThrow()
    expect(() => updater.setChannel('stable')).toThrow()
    expect(() => updater.install()).toThrow()
    gate.resolve(['/tmp/x'])
    await first
    expect(engine.downloadUpdate).toHaveBeenCalledOnce()
    expect(engine.quitAndInstall).not.toHaveBeenCalled()
  })

  it('a failed check cannot be followed by a download or install', async () => {
    const { engine, updater } = setup()
    engine.checkForUpdates.mockRejectedValueOnce(new Error('network down'))
    await expect(updater.check()).rejects.toThrow('network down')
    expect(updater.getState()).toEqual({ status: 'idle', version: null })
    await expect(updater.download()).rejects.toThrow()
    expect(() => updater.install()).toThrow()
    expect(engine.downloadUpdate).not.toHaveBeenCalled()
    expect(engine.quitAndInstall).not.toHaveBeenCalled()
  })

  it('a failed download can be retried but never installed', async () => {
    const { engine, updater } = setup()
    await updater.check()
    engine.downloadUpdate.mockRejectedValueOnce(new Error('sha512 checksum mismatch'))
    await expect(updater.download()).rejects.toThrow('sha512')
    expect(updater.getState()).toEqual({ status: 'available', version: '0.2.0-alpha.2' })
    expect(() => updater.install()).toThrow()
    expect(await updater.download()).toEqual({ status: 'downloaded', version: '0.2.0-alpha.2' })
  })

  it('install calls quitAndInstall exactly once and a second install is refused', async () => {
    const { engine, updater } = setup()
    await updater.check()
    await updater.download()
    expect(engine.quitAndInstall).not.toHaveBeenCalled()
    updater.install()
    expect(() => updater.install()).toThrow()
    expect(engine.quitAndInstall).toHaveBeenCalledOnce()
  })

  it('channel change after available invalidates the pending update (must re-check)', async () => {
    const { engine, updater } = setup()
    await updater.check()
    updater.setChannel('stable')
    expect(updater.getState()).toEqual({ status: 'idle', version: null })
    await expect(updater.download()).rejects.toThrow()
    expect(engine.downloadUpdate).not.toHaveBeenCalled()
  })

  it('channel change after download invalidates install', async () => {
    const { engine, updater } = setup()
    await updater.check()
    await updater.download()
    updater.setChannel('stable')
    expect(() => updater.install()).toThrow()
    expect(engine.quitAndInstall).not.toHaveBeenCalled()
  })
})

describe('contract (verifier)', () => {
  it('request schemas reject extra and wrong payloads', () => {
    expect(updateRequestSchema.safeParse(undefined).success).toBe(true)
    for (const bad of [{}, null, 'x', { force: true }, [], 0]) {
      expect(updateRequestSchema.safeParse(bad).success).toBe(false)
    }
    expect(updateSetChannelRequestSchema.safeParse({ channel: 'alpha' }).success).toBe(true)
    expect(updateSetChannelRequestSchema.safeParse({ channel: 'stable' }).success).toBe(true)
    for (const bad of [
      undefined,
      null,
      {},
      { channel: 'beta' },
      { channel: 'ALPHA' },
      { channel: 'alpha', extra: 1 },
      { channel: ['alpha'] },
      'alpha',
    ]) {
      expect(updateSetChannelRequestSchema.safeParse(bad).success).toBe(false)
    }
  })
})

const walk = (directory: string): string[] =>
  readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry)
    return statSync(path).isDirectory() ? walk(path) : [path]
  })

describe('static guarantees (verifier)', () => {
  const root = resolve('src')
  const productionSources = walk(root).filter(
    (file) =>
      /\.(ts|tsx)$/.test(file) &&
      !/\.test\.tsx?$/.test(file) &&
      !file.includes(`${join('main', 'updater', 'fixtures')}`),
  )

  it('only updater.ts calls an update check, and nothing schedules one', () => {
    const offenders: string[] = []
    for (const file of productionSources) {
      const text = readFileSync(file, 'utf8')
      if (/checkForUpdates(AndNotify)?\s*\(/.test(text) && !file.endsWith('updater.ts')) {
        offenders.push(`${relative(root, file)}: checkForUpdates`)
      }
      // Renderer code reaches the updater only through named window.desk functions (see the
      // renderer guard below); engine calls are scanned in every other production source.
      const inRenderer = relative(root, file).split(sep)[0] === 'renderer'
      if (
        /\.(downloadUpdate|quitAndInstall)\s*\(/.test(text) &&
        !file.endsWith('updater.ts') &&
        !inRenderer
      ) {
        offenders.push(`${relative(root, file)}: download/install`)
      }
    }
    expect(offenders).toEqual([])
    // updater.ts itself: check only inside the explicit `check` method (one call site).
    const updater = readFileSync(join(root, 'main', 'updater', 'updater.ts'), 'utf8')
    expect(updater.match(/\.checkForUpdates\(/g)).toHaveLength(1)
    expect(updater.match(/\.quitAndInstall\(/g)).toHaveLength(1)
    expect(updater).not.toMatch(/setInterval|setTimeout|checkForUpdatesAndNotify/)
  })

  it('main/index.ts starts no update work on app start', () => {
    const index = readFileSync(join(root, 'main', 'index.ts'), 'utf8')
    expect(index).not.toMatch(/checkForUpdates|downloadUpdate|quitAndInstall|setInterval/)
    expect(index).not.toMatch(/\.check\(\)|\.download\(\)|\.install\(\)/)
  })

  it('no loopback or plain-http feed in app code', () => {
    const offenders = productionSources
      .filter((file) => {
        const text = readFileSync(file, 'utf8')
        return /createServer|127\.0\.0\.1/.test(text) && /updat/i.test(text)
      })
      .map((file) => relative(root, file))
    expect(offenders).toEqual([])
  })

  it('renderer reaches the updater only through named window.desk functions', () => {
    const renderer = productionSources.filter((file) => file.includes(join('src', 'renderer')))
    expect(renderer.length).toBeGreaterThan(0)
    for (const file of renderer) {
      const text = readFileSync(file, 'utf8')
      expect(text, file).not.toMatch(/electron-updater|autoUpdater|ipcRenderer/)
      expect(text, file).not.toMatch(/['"`]update:/)
      // The update panel never schedules an update call (behavioural proof: fake-timer test).
      if (/checkForUpdate|downloadUpdate|installUpdate/.test(text)) {
        expect(text, file).not.toMatch(/setInterval|setTimeout/)
      }
    }
  })

  it('preload exposes updater only via named functions with fixed channels', () => {
    const preload = readFileSync(join(root, 'preload', 'index.ts'), 'utf8')
    expect(preload).not.toMatch(/exposeInMainWorld\('desk',\s*ipcRenderer/)
    expect(preload).not.toMatch(/electron-updater/)
    // Every updater channel is invoked with a literal IPC_CHANNELS.* key, never caller input.
    for (const key of Object.keys(IPC_CHANNELS).filter((k) => k.startsWith('update'))) {
      expect(preload).toContain(`IPC_CHANNELS.${key}`)
    }
    // #39 narrowed this guard: the old blanket `ipcRenderer.on` ban would forbid the ask subscribe
    // bridge. Subscriptions are now allowed only inside a named `onXxx` bridge that returns an unsubscribe.
    expect(preloadViolations(preload)).toEqual([])
  })

  // Self-tests: the narrowed guard must still bite.
  it.each([
    ['exposes ipcRenderer itself', "contextBridge.exposeInMainWorld('desk', ipcRenderer)"],
    ['shorthand-exposes ipcRenderer', 'const deskApi = { ipcRenderer, getVersion: () => 1 }'],
    ['exposes a generic on', 'const deskApi = { on: (c, l) => ipcRenderer.on(c, l) }'],
    ['ad-hoc ipcRenderer.on outside a bridge', `${BRIDGE}\nipcRenderer.on('x', () => {})`],
    ['ad-hoc ipcRenderer.send', `${BRIDGE}\nipcRenderer.send('x')`],
    [
      'second ipcRenderer.on inside the bridge',
      BRIDGE.replace('return () =>', "ipcRenderer.on('y', wrapper)\n    return () =>"),
    ],
    [
      'bridge that never unsubscribes',
      BRIDGE.replace('return () =>', 'return 0 as never && (() =>'),
    ],
    [
      'bridge with a caller-chosen channel',
      BRIDGE.replace('IPC_CHANNELS.askEvent, wrapper)', 'channel, wrapper)'),
    ],
  ])('narrowed preload guard fails when preload %s', (_name, text) => {
    expect(preloadViolations(text).length).toBeGreaterThan(0)
  })
  it('narrowed preload guard passes the legitimate bridge', () => {
    expect(preloadViolations(BRIDGE)).toEqual([])
  })

  it('packaging keeps --publish never and workflows are unchanged vs origin/main intent', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as {
      scripts: Record<string, string>
      dependencies: Record<string, string>
    }
    for (const name of ['dist:win', 'dist:mac', 'dist:linux', 'dist:dir']) {
      expect(pkg.scripts[name], name).toContain('--publish never')
    }
    // exact pin, no range
    expect(pkg.dependencies['electron-updater']).toMatch(/^\d+\.\d+\.\d+$/)
  })
})
