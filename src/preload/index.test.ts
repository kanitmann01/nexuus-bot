// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  exposed: {} as Record<string, unknown>,
  invoke: vi.fn(async () => ({ ok: true })),
}))

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (name: string, api: unknown) => {
      electron.exposed[name] = api
    },
  },
  ipcRenderer: { invoke: electron.invoke },
}))

interface Desk {
  getWorkbookDelta(): Promise<unknown>
}

describe('preload desk API: workbook delta', () => {
  beforeEach(async () => {
    vi.resetModules()
    electron.invoke.mockClear()
    await import('./index')
  })

  it('exposes getWorkbookDelta as a named function on window.desk', () => {
    expect(typeof (electron.exposed.desk as Desk).getWorkbookDelta).toBe('function')
  })

  it('invokes only the workbook:delta channel with no renderer-supplied data', async () => {
    await (electron.exposed.desk as Desk).getWorkbookDelta()

    expect(electron.invoke).toHaveBeenCalledTimes(1)
    const [channel, payload] = electron.invoke.mock.calls[0] as unknown as [string, unknown?]
    expect(channel).toBe('workbook:delta')
    expect([undefined, {}]).toContainEqual(payload)
  })

  it('does not expose ipcRenderer on the bridge', () => {
    expect(Object.keys(electron.exposed.desk as object)).not.toContain('ipcRenderer')
  })
})
