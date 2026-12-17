// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  exposed: {} as Record<string, unknown>,
  invoke: vi.fn(async () => ({ ok: true })),
  handlers: new Map<string, Set<(...args: unknown[]) => void>>(),
  on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
    const listeners = electron.handlers.get(channel) ?? new Set()
    listeners.add(listener)
    electron.handlers.set(channel, listeners)
  }),
  removeListener: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
    electron.handlers.get(channel)?.delete(listener)
  }),
  emit(channel: string): void {
    for (const listener of electron.handlers.get(channel) ?? []) listener()
  },
}))

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (name: string, api: unknown) => {
      electron.exposed[name] = api
    },
  },
  ipcRenderer: {
    invoke: electron.invoke,
    on: electron.on,
    removeListener: electron.removeListener,
  },
}))

interface Desk {
  getWorkbookDelta(): Promise<unknown>
  getBrief(): Promise<unknown>
  getCalendar(): Promise<unknown>
}

interface SourcesDesk {
  getSourceFreshness(): Promise<unknown>
  readSourceNow(request: { source: string }): Promise<unknown>
  onSourcesChanged(listener: () => void): () => void
}

interface ArrivalDesk {
  getArrivalState(): Promise<unknown>
  completeArrival(): Promise<unknown>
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

describe('preload desk API: source freshness', () => {
  beforeEach(async () => {
    vi.resetModules()
    electron.invoke.mockClear()
    await import('./index')
  })

  it('invokes the freshness and read-now channels with the named source only', async () => {
    const desk = electron.exposed.desk as SourcesDesk
    await desk.getSourceFreshness()
    await desk.readSourceNow({ source: 'workbook' })

    expect(electron.invoke.mock.calls).toEqual([
      ['sources:freshness', {}],
      ['sources:read-now', { source: 'workbook' }],
    ])
  })

  it('forwards sources:changed to the listener until unsubscribed', async () => {
    const desk = electron.exposed.desk as SourcesDesk
    const listener = vi.fn()
    const unsubscribe = desk.onSourcesChanged(listener)
    electron.emit('sources:changed')
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
    unsubscribe()
    electron.emit('sources:changed')
    expect(listener).toHaveBeenCalledTimes(1)
    expect(electron.removeListener).toHaveBeenCalledTimes(1)
  })
})

describe('preload desk API: arrival', () => {
  beforeEach(async () => {
    vi.resetModules()
    electron.invoke.mockClear()
    await import('./index')
  })

  it('invokes only the arrival channels with no renderer-supplied data', async () => {
    const desk = electron.exposed.desk as ArrivalDesk
    await desk.getArrivalState()
    await desk.completeArrival()

    expect(electron.invoke.mock.calls).toEqual([['arrival:get'], ['arrival:complete']])
  })
})

describe('preload desk API: data source check', () => {
  beforeEach(async () => {
    vi.resetModules()
    electron.invoke.mockClear()
    await import('./index')
  })

  it('sends the folder to inspect over the check channel', async () => {
    interface CheckDesk {
      checkDataSource(path: string | null): Promise<unknown>
    }

    await (electron.exposed.desk as CheckDesk).checkDataSource('D:/work/notes')
    await (electron.exposed.desk as CheckDesk).checkDataSource(null)

    expect(electron.invoke.mock.calls).toEqual([
      ['data-source:check', { path: 'D:/work/notes' }],
      ['data-source:check', { path: null }],
    ])
  })
})

describe('preload desk API: opening brief', () => {
  beforeEach(async () => {
    vi.resetModules()
    electron.invoke.mockClear()
    await import('./index')
  })

  it('exposes getBrief as a named function on window.desk', () => {
    expect(typeof (electron.exposed.desk as Desk).getBrief).toBe('function')
  })

  it('invokes only brief:get with exactly {} and nothing the renderer supplied', async () => {
    await (electron.exposed.desk as Desk).getBrief()

    expect(electron.invoke).toHaveBeenCalledTimes(1)
    // The main-side schema is strict {}: an omitted payload would be rejected.
    expect(electron.invoke.mock.calls[0]).toEqual(['brief:get', {}])
  })

  it('returns whatever the main process answered', async () => {
    electron.invoke.mockResolvedValueOnce({ ok: true, data: 'from-main' } as never)

    expect(await (electron.exposed.desk as Desk).getBrief()).toEqual({
      ok: true,
      data: 'from-main',
    })
  })
})

describe('preload desk API: calendar', () => {
  beforeEach(async () => {
    vi.resetModules()
    electron.invoke.mockClear()
    await import('./index')
  })

  it('invokes only calendar:get with exactly {} and nothing the renderer supplied', async () => {
    await (electron.exposed.desk as Desk).getCalendar()

    expect(electron.invoke).toHaveBeenCalledTimes(1)
    expect(electron.invoke.mock.calls[0]).toEqual(['calendar:get', {}])
  })

  // Pins that the renderer cannot name the file: both connect calls carry no payload.
  it('invokes the connect channels with no renderer payload', async () => {
    interface ConnectDesk {
      pickCalendarFile(): Promise<unknown>
      disconnectCalendar(): Promise<unknown>
    }
    const desk = electron.exposed.desk as ConnectDesk
    await desk.pickCalendarFile()
    await desk.disconnectCalendar()

    expect(electron.invoke.mock.calls).toEqual([['calendar:pick-file'], ['calendar:disconnect']])
  })
})

describe('preload desk API: key commitment and owner actions', () => {
  beforeEach(async () => {
    vi.resetModules()
    electron.invoke.mockClear()
    await import('./index')
  })

  it('invokes only the typed commitment channels with the request as payload', async () => {
    interface CommitmentDesk {
      getKeyCommitment(mode?: string): Promise<unknown>
      setKeyCommitmentCheck(request: unknown): Promise<unknown>
      addCommitment(request: unknown): Promise<unknown>
      editCommitment(request: unknown): Promise<unknown>
      setCommitmentStatus(request: unknown): Promise<unknown>
      reopenCommitment(request: unknown): Promise<unknown>
    }
    const desk = electron.exposed.desk as CommitmentDesk
    await desk.getKeyCommitment()
    await desk.getKeyCommitment('refresh')
    await desk.getKeyCommitment('cache-only')
    const check = { planRevision: 'a'.repeat(64), itemId: 'b'.repeat(64), checked: true }
    await desk.setKeyCommitmentCheck(check)
    await desk.addCommitment({ text: 'Book it' })
    await desk.editCommitment({ id: 'x', text: 'Edited' })
    await desk.setCommitmentStatus({ id: 'x', status: 'done' })
    await desk.reopenCommitment({ id: 'x' })

    expect(electron.invoke.mock.calls).toEqual([
      ['calendar:commitment', { mode: 'ensure' }],
      ['calendar:commitment', { mode: 'refresh' }],
      ['calendar:commitment', { mode: 'cache-only' }],
      ['calendar:commitment-check', check],
      ['commitment:add', { text: 'Book it' }],
      ['commitment:edit', { id: 'x', text: 'Edited' }],
      ['commitment:set-status', { id: 'x', status: 'done' }],
      ['commitment:reopen', { id: 'x' }],
    ])
  })
})
