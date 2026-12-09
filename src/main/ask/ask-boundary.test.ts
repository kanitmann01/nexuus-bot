// @vitest-environment node
// RED tests for #39: the preload bridge (named functions only) and the "no localhost HTTP" rule.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC_CHANNELS } from '../../shared/ipc-channels'

const electron = vi.hoisted(() => ({
  exposed: {} as Record<string, Record<string, (...a: unknown[]) => unknown>>,
  invoke: vi.fn(async () => ({ ok: true })),
  on: vi.fn(),
  removeListener: vi.fn(),
  removeAllListeners: vi.fn(),
}))
vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (n: string, api: never) => {
      electron.exposed[n] = api
    },
  },
  ipcRenderer: {
    invoke: electron.invoke,
    on: electron.on,
    removeListener: electron.removeListener,
    removeAllListeners: electron.removeAllListeners,
  },
}))

const desk = () => electron.exposed.desk as Record<string, (...a: unknown[]) => unknown>
const REQ = { requestId: '00000000-0000-4000-8000-000000000001', question: 'q' }

describe('ask channels and preload bridge', () => {
  beforeEach(async () => {
    vi.resetModules()
    for (const f of [
      electron.invoke,
      electron.on,
      electron.removeListener,
      electron.removeAllListeners,
    ])
      f.mockClear()
    await import('../../preload/index')
  })

  it('names the three channels', () => {
    expect(IPC_CHANNELS).toMatchObject({
      askStart: 'ask:start',
      askCancel: 'ask:cancel',
      askEvent: 'ask:event',
    })
  })

  // the bridge is named functions: each maps to exactly one channel with the request unchanged
  it.each<[string, unknown, string]>([
    ['startAsk', REQ, 'ask:start'],
    ['cancelAsk', { requestId: REQ.requestId }, 'ask:cancel'],
  ])('%s invokes only its channel', async (fn, payload, channel) => {
    await desk()[fn]?.(payload)
    expect(electron.invoke.mock.calls).toEqual([[channel, payload]])
  })

  // listener leak / privilege leak: payload only, idempotent removal of the same private wrapper
  it('onAskEvent passes only the payload and its unsubscribe removes the same wrapper once', () => {
    const cb = vi.fn()
    const off = desk().onAskEvent?.(cb) as () => void
    expect(typeof off).toBe('function')
    expect(electron.on).toHaveBeenCalledTimes(1)
    const [channel, wrapper] = electron.on.mock.calls[0] as unknown as [
      string,
      (...a: unknown[]) => void,
    ]
    expect(channel).toBe('ask:event')
    const payload = { requestId: 'x', seq: 0, type: 'chunk', text: 'A' }
    wrapper({ sender: 'electron-event-object' }, payload)
    expect(cb.mock.calls).toEqual([[payload]])
    off()
    off()
    expect(electron.removeListener.mock.calls).toEqual([['ask:event', wrapper]])
    expect(electron.removeAllListeners).not.toHaveBeenCalled()
  })

  it('exposes no ipcRenderer, raw send/on, or channel names', () => {
    const keys = Object.keys(desk())
    expect(keys).toEqual(expect.arrayContaining(['startAsk', 'cancelAsk', 'onAskEvent']))
    expect(keys.filter((k) => /ipcRenderer|^(send|on|invoke)$/.test(k))).toEqual([])
    expect(Object.keys(electron.exposed)).toEqual(['desk'])
  })
})

describe('no localhost HTTP in the ask path (AGENTS.md)', () => {
  const root = join(__dirname, '..', '..')
  const list = (dir: string, re: RegExp) =>
    readdirSync(join(root, dir))
      .filter((f) => re.test(f) && !/\.test\./.test(f))
      .map((f) => join(root, dir, f))
  const files = [
    ...list('main/ask', /\.tsx?$/),
    ...list('shared', /^ask.*\.ts$/),
    ...list('renderer/src', /^ask.*\.tsx?$/),
    join(root, 'preload/index.ts'),
    join(root, 'main/model/model-client.ts'),
  ]

  // the scan must cover the new files, or it passes vacuously
  it('scans the service, the renderer view and the shared contract', () => {
    const names = files.map((f) => f.slice(root.length).replaceAll('\\', '/'))
    expect(names.some((n) => n.startsWith('/main/ask/ask-service'))).toBe(true)
    expect(names.some((n) => n.startsWith('/renderer/src/ask-view'))).toBe(true)
    expect(names.some((n) => n.startsWith('/shared/ask'))).toBe(true)
  })

  it.each([
    ['loopback address', /127\.0\.0\.1|\[::1\]/],
    ['localhost', /localhost/i],
    ['an HTTP server', /createServer|node:http['"]|from ['"]http['"]|node:net['"]|\.listen\(/],
  ])('no ask-related production file contains %s', (_n, re) => {
    for (const f of files) expect([f, re.test(readFileSync(f, 'utf8'))]).toEqual([f, false])
  })
})
