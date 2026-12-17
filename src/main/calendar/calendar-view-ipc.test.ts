// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { type CalendarView, calendarViewSchema } from '../../shared/calendar'
import { handleCalendarViewRequest } from '../ipc'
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

describe('handleCalendarViewRequest', () => {
  it('answers a trusted sender with the calendar view', async () => {
    const result = await handleCalendarViewRequest({
      senderUrl: APP_URL,
      payload: {},
      navigationTargets,
      readCalendarView: async () => sample,
    })
    expect(result).toEqual({ ok: true, data: sample })
  })

  it('refuses full paths at the IPC boundary even if a reader regresses', () => {
    for (const path of ['C:/private/work.ics', 'C:\\private\\work.ics', '/home/private/work.ics']) {
      expect(calendarViewSchema.safeParse({ ...sample, path }).success).toBe(false)
    }
  })

  it('rejects a foreign or missing sender before reading anything', async () => {
    const readCalendarView = vi.fn(async () => sample)
    const expected = { ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } }
    for (const senderUrl of ['https://evil.example/', null]) {
      expect(
        await handleCalendarViewRequest({
          senderUrl,
          payload: {},
          navigationTargets,
          readCalendarView,
        }),
      ).toEqual(expected)
    }
    expect(readCalendarView).not.toHaveBeenCalled()
  })

  it('rejects a payload the contract does not describe', async () => {
    const readCalendarView = vi.fn(async () => sample)
    expect(
      await handleCalendarViewRequest({
        senderUrl: APP_URL,
        payload: { path: 'C:/secret.ics' },
        navigationTargets,
        readCalendarView,
      }),
    ).toEqual({ ok: false, error: { code: 'INVALID_PAYLOAD', message: expect.any(String) } })
    expect(readCalendarView).not.toHaveBeenCalled()
  })

  it('turns an unreadable calendar into a typed envelope with its message', async () => {
    const result = await handleCalendarViewRequest({
      senderUrl: APP_URL,
      payload: {},
      navigationTargets,
      readCalendarView: async () => {
        throw new CalendarFileError('file_missing', 'The calendar file was not found.')
      },
    })

    expect(result).toEqual({
      ok: false,
      error: { code: 'CALENDAR_UNAVAILABLE', message: 'The calendar file was not found.' },
    })
  })

  it('refuses to hand the renderer a view that breaks its schema', async () => {
    await expect(
      handleCalendarViewRequest({
        senderUrl: APP_URL,
        payload: {},
        navigationTargets,
        readCalendarView: async () => ({ ...sample, events: [{ uid: '' }] }) as never,
      }),
    ).rejects.toThrow()
  })

  it('lets an unexpected failure surface instead of hiding it as unavailable', async () => {
    await expect(
      handleCalendarViewRequest({
        senderUrl: APP_URL,
        payload: {},
        navigationTargets,
        readCalendarView: async () => {
          throw new Error('database closed')
        },
      }),
    ).rejects.toThrow('database closed')
  })
})
