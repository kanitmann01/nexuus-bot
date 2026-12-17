// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { CalendarView } from '../../shared/calendar'
import { IPC_CHANNELS } from '../../shared/ipc-channels'
import { type CalendarPickFileData, calendarPickFileDataSchema } from '../../shared/ipc-contract'
import {
  guardIpcHandlerAsync,
  handleCalendarDisconnect,
  handleCalendarPickFile,
  type IpcHandlerOptions,
  registerIpcHandlers,
} from '../ipc'
import { CalendarFileError } from './calendar-file'

const APP_URL = 'file:///C:/app/out/renderer/index.html'
const navigationTargets = { appFileUrl: APP_URL, devServerUrl: undefined }

const sample: CalendarView = {
  connected: true,
  path: 'work.ics',
  events: [
    {
      uid: 'one',
      summary: 'Standup',
      startsAt: 1_775_000_000_000,
      endsAt: null,
      location: null,
      allDay: false,
      attendees: 0,
      attendeeNames: [],
      conflict: false,
      prep: [],
    },
  ],
  generatedAt: null,
  sourceKind: 'ics',
}

const picked: CalendarPickFileData = { changed: true, view: sample }

describe('handleCalendarPickFile', () => {
  it('refuses an untrusted sender before the dialog seam runs', async () => {
    const pickFile = vi.fn(async () => picked)
    const expected = { ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } }
    for (const senderUrl of ['https://evil.example/', null]) {
      expect(
        await handleCalendarPickFile({
          senderUrl,
          payload: undefined,
          navigationTargets,
          pickFile,
        }),
      ).toEqual(expected)
    }
    expect(pickFile).not.toHaveBeenCalled()
  })

  it('refuses a non-void payload, so the renderer can never name a path', async () => {
    const pickFile = vi.fn(async () => picked)
    expect(
      await handleCalendarPickFile({
        senderUrl: APP_URL,
        payload: { path: 'C:/secret.ics' },
        navigationTargets,
        pickFile,
      }),
    ).toEqual({ ok: false, error: { code: 'INVALID_PAYLOAD', message: expect.any(String) } })
    expect(pickFile).not.toHaveBeenCalled()
  })

  it('answers a trusted sender with the picked view', async () => {
    expect(
      await handleCalendarPickFile({
        senderUrl: APP_URL,
        payload: undefined,
        navigationTargets,
        pickFile: async () => picked,
      }),
    ).toEqual({ ok: true, data: picked })
  })

  it('does not expose a directory on the nested picked view or in its error', async () => {
    const view = { ...sample, path: String.raw`\\server\private-folder\work.ics` }
    const result = await guardIpcHandlerAsync(() =>
      handleCalendarPickFile({
        senderUrl: APP_URL,
        payload: undefined,
        navigationTargets,
        pickFile: async () => ({ changed: true, view }),
      }),
    )
    expect(result).toMatchObject({ ok: false, error: { code: 'INTERNAL' } })
    expect(JSON.stringify(result)).not.toContain('private-folder')
  })

  // Pins the strict union: a cancelled pick cannot smuggle a view through.
  it('rejects a cancelled pick that carries a view', () => {
    expect(calendarPickFileDataSchema.safeParse({ changed: false, view: sample }).success).toBe(
      false,
    )
  })

  it('maps a refused file to CALENDAR_FILE_INVALID with the reader message', async () => {
    const result = await handleCalendarPickFile({
      senderUrl: APP_URL,
      payload: undefined,
      navigationTargets,
      pickFile: async () => {
        throw new CalendarFileError(
          'no_events',
          'This file is not an iCalendar file with any events.',
        )
      },
    })

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'CALENDAR_FILE_INVALID',
        message: 'This file is not an iCalendar file with any events.',
      },
    })
  })

  it('lets an unexpected failure surface instead of hiding it as a bad file', async () => {
    const pickFile = async (): Promise<CalendarPickFileData> => {
      throw new Error('database closed')
    }
    await expect(
      handleCalendarPickFile({
        senderUrl: APP_URL,
        payload: undefined,
        navigationTargets,
        pickFile,
      }),
    ).rejects.toThrow('database closed')
    await expect(
      guardIpcHandlerAsync(() =>
        handleCalendarPickFile({
          senderUrl: APP_URL,
          payload: undefined,
          navigationTargets,
          pickFile,
        }),
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: 'INTERNAL' } })
  })
})

describe('handleCalendarDisconnect', () => {
  const disconnected: CalendarView = {
    connected: false,
    path: null,
    events: [],
    generatedAt: null,
    sourceKind: null,
  }

  it('refuses an untrusted sender before disconnecting', async () => {
    const disconnect = vi.fn(async () => disconnected)
    expect(
      await handleCalendarDisconnect({
        senderUrl: 'https://evil.example/',
        payload: undefined,
        navigationTargets,
        disconnect,
      }),
    ).toEqual({ ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } })
    expect(disconnect).not.toHaveBeenCalled()
  })

  it('refuses a non-void payload', async () => {
    const disconnect = vi.fn(async () => disconnected)
    expect(
      await handleCalendarDisconnect({
        senderUrl: APP_URL,
        payload: {},
        navigationTargets,
        disconnect,
      }),
    ).toEqual({ ok: false, error: { code: 'INVALID_PAYLOAD', message: expect.any(String) } })
    expect(disconnect).not.toHaveBeenCalled()
  })

  it('answers a trusted sender with the disconnected view', async () => {
    expect(
      await handleCalendarDisconnect({
        senderUrl: APP_URL,
        payload: undefined,
        navigationTargets,
        disconnect: async () => disconnected,
      }),
    ).toEqual({ ok: true, data: disconnected })
  })
})

describe('calendar connect wiring', () => {
  // Pins that both channels are registered and reach the calendar API.
  it('registers both channels and routes them to the calendar API', async () => {
    type Listener = (event: { senderFrame: { url: string } | null }, payload?: unknown) => unknown
    const listeners = new Map<string, Listener>()
    const ipcMain = {
      handle: (channel: string, listener: Listener) => listeners.set(channel, listener),
    }
    const pickFile = vi.fn(async () => picked)
    const disconnect = vi.fn(
      async (): Promise<CalendarView> => ({
        connected: false,
        path: null,
        events: [],
        generatedAt: null,
        sourceKind: null,
      }),
    )
    registerIpcHandlers(
      ipcMain as unknown as Parameters<typeof registerIpcHandlers>[0],
      {
        navigationTargets,
        calendar: { pickFile, disconnect },
        model: {},
      } as unknown as IpcHandlerOptions,
    )

    const pick = listeners.get(IPC_CHANNELS.calendarPickFile)
    const disconnectListener = listeners.get(IPC_CHANNELS.calendarDisconnect)
    if (!pick || !disconnectListener) {
      throw new Error('calendar connect channels were not registered')
    }
    const event = { senderFrame: { url: APP_URL } }
    await expect(pick(event)).resolves.toEqual({ ok: true, data: picked })
    await expect(disconnectListener(event)).resolves.toEqual({
      ok: true,
      data: { connected: false, path: null, events: [], generatedAt: null, sourceKind: null },
    })
    expect(pickFile).toHaveBeenCalledTimes(1)
    expect(disconnect).toHaveBeenCalledTimes(1)
  })
})
