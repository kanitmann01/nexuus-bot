// @vitest-environment node
// Pins the brief:narrative channel: registered, typed, sender-checked, no leaks.
import { pathToFileURL } from 'node:url'
import type { IpcMain } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import type { Brief } from '../shared/brief'
import { IPC_CHANNELS } from '../shared/ipc-contract'
import { handleBriefNarrativeRequest, registerIpcHandlers } from './ipc'

const appFileUrl = pathToFileURL('/app/out/renderer/index.html').toString()
const navigationTargets = { appFileUrl, devServerUrl: 'http://localhost:5173' }
const narrative: NonNullable<Brief['narrative']> = {
  status: 'ok',
  text: 'Pay the tax notice.',
  call: { id: 'c1', purpose: 'brief' },
  manifest: ['brief:workbook:ok'],
}
const invalid = { ok: false, error: { code: 'INVALID_PAYLOAD', message: expect.any(String) } }
const untrusted = { ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } }

const call = (
  senderUrl: string | null,
  payload: unknown,
  readBriefNarrative = vi.fn(async () => narrative),
) => ({
  readBriefNarrative,
  result: handleBriefNarrativeRequest({
    senderUrl,
    payload,
    navigationTargets,
    readBriefNarrative,
  }),
})

describe('brief:narrative', () => {
  it('has its own channel name', () => {
    expect(IPC_CHANNELS.briefNarrative).toBe('brief:narrative')
    expect(IPC_CHANNELS.briefNarrative).not.toBe(IPC_CHANNELS.briefGet)
  })

  it('answers a trusted sender and passes only the validated generatedAt', async () => {
    const { result, readBriefNarrative } = call(appFileUrl, { generatedAt: 1_772_611_200_000 })
    expect(await result).toEqual({ ok: true, data: narrative })
    expect(readBriefNarrative).toHaveBeenCalledWith(1_772_611_200_000)
  })

  it.each([
    ['a foreign origin', 'https://evil.example/'],
    ['a missing sender', null],
  ])('rejects %s before reading anything', async (_name, url) => {
    const { result, readBriefNarrative } = call(url, { generatedAt: 1 })
    expect(await result).toEqual(untrusted)
    expect(readBriefNarrative).not.toHaveBeenCalled()
  })

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['an empty object', {}],
    ['a string id', { generatedAt: '1' }],
    ['a float', { generatedAt: 1.5 }],
    ['an unsafe integer', { generatedAt: 2 ** 60 }],
    ['an extra key', { generatedAt: 1, path: '/etc/passwd' }],
  ])('rejects %s as INVALID_PAYLOAD without reading', async (_name, payload) => {
    const { result, readBriefNarrative } = call(appFileUrl, payload)
    expect(await result).toEqual(invalid)
    expect(readBriefNarrative).not.toHaveBeenCalled()
  })

  it('refuses a malformed narrative from the reader instead of passing it on', async () => {
    const bad = vi.fn(async () => ({ status: 'ok', text: '' }) as never)
    await expect(call(appFileUrl, { generatedAt: 1 }, bad).result).rejects.toThrow()
  })
})

describe('brief:narrative through registerIpcHandlers', () => {
  const register = (readBriefNarrative?: (at: number) => Promise<typeof narrative>) => {
    const listeners = new Map<string, (event: unknown, payload?: unknown) => Promise<unknown>>()
    registerIpcHandlers(
      { handle: (channel: string, fn: never) => listeners.set(channel, fn) } as unknown as IpcMain,
      {
        navigationTargets,
        readBrief: () => {
          throw new Error('narrative must not re-read the brief')
        },
        readBriefNarrative,
      } as never,
    )
    return listeners.get(IPC_CHANNELS.briefNarrative)
  }

  it('registers the handler and hides internal failures behind a generic envelope', async () => {
    const leak = '/Users/me/private.db: disk I/O error'
    const handler = register(async () => {
      throw new Error(leak)
    })
    if (!handler) throw new Error('not registered')
    const result = await handler({ senderFrame: { url: appFileUrl } }, { generatedAt: 1 })
    expect(result).toMatchObject({ ok: false, error: { code: 'INTERNAL' } })
    expect(JSON.stringify(result)).not.toContain(leak)
  })

  it('fails closed with no reader configured', async () => {
    const handler = register(undefined)
    expect(await handler?.({ senderFrame: { url: appFileUrl } }, { generatedAt: 1 })).toMatchObject(
      {
        ok: false,
      },
    )
  })
})
