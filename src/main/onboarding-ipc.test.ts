// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { IPC_CHANNELS } from '../shared/ipc-contract'
import type { OnboardingExport } from '../shared/onboarding'
import { type DatabaseHandle, openDatabase } from './database/database'
import {
  handleOnboardingExport,
  handleOnboardingRecord,
  type IpcHandlerOptions,
  registerIpcHandlers,
} from './ipc'
import { createOnboardingLog, type OnboardingLog } from './onboarding/onboarding-store'

const appFileUrl = 'file:///C:/app/out/renderer/index.html'
const navigationTargets = { appFileUrl, devServerUrl: undefined }
const SESSION = '8f1f7a52-6a5e-4c2b-9b8f-2a1d3c4e5f60'

let directory: string
let database: DatabaseHandle
let onboarding: OnboardingLog

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'onboarding-ipc-'))
  database = openDatabase(directory)
  onboarding = createOnboardingLog({ database, sessionId: SESSION, now: () => 42 })
})

afterEach(() => {
  database.close()
  rmSync(directory, { recursive: true, force: true })
})

const input = (overrides: {
  senderUrl?: string | null
  payload?: unknown
  onboarding?: OnboardingLog | undefined
}): Parameters<typeof handleOnboardingRecord>[0] => ({
  senderUrl: overrides.senderUrl === undefined ? appFileUrl : overrides.senderUrl,
  payload: overrides.payload,
  navigationTargets,
  onboarding: 'onboarding' in overrides ? overrides.onboarding : onboarding,
})

describe('onboarding IPC', () => {
  it('refuses an untrusted sender for both record and export', () => {
    for (const handler of [handleOnboardingRecord, handleOnboardingExport]) {
      expect(handler(input({ senderUrl: 'https://evil.example' }))).toEqual({
        ok: false,
        error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) },
      })
    }
  })

  it('rejects free-form text, unknown fields and forbidden values', () => {
    for (const payload of [
      // A prompt or answer has no field in the contract.
      { eventName: 'first_ask_sent', prompt: 'my private question', answer: 'the answer' },
      { eventName: 'first_ask_sent', properties: { prompt: 'my private question' } },
      { eventName: 'first_ask_sent', properties: { result: 'person@example.com' } },
      { eventName: 'first_ask_sent', properties: { code: 'sk-live-secret' } },
      { eventName: 'not_an_event' },
    ]) {
      expect(handleOnboardingRecord(input({ payload }))).toEqual({
        ok: false,
        error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
      })
    }
  })

  it('answers ONBOARDING_UNAVAILABLE when the log is not wired', () => {
    expect(
      handleOnboardingRecord(
        input({ payload: { eventName: 'arrival_viewed' }, onboarding: undefined }),
      ),
    ).toEqual({
      ok: false,
      error: { code: 'ONBOARDING_UNAVAILABLE', message: expect.any(String) },
    })
    expect(handleOnboardingExport(input({ onboarding: undefined }))).toEqual({
      ok: false,
      error: { code: 'ONBOARDING_UNAVAILABLE', message: expect.any(String) },
    })
  })

  it('records a validated event and exports it as JSON', () => {
    expect(handleOnboardingRecord(input({ payload: { eventName: 'arrival_viewed' } }))).toEqual({
      ok: true,
      data: { recorded: true },
    })

    const result = handleOnboardingExport(input({}))
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('export failed')
    const payload = JSON.parse(result.data.json) as OnboardingExport
    expect(result.data.count).toBe(1)
    expect(payload.events[0]).toMatchObject({
      sessionId: SESSION,
      eventName: 'arrival_viewed',
      stepId: 'arrival',
    })
  })

  it('rejects an export payload the contract does not describe', () => {
    expect(handleOnboardingExport(input({ payload: { all: true } }))).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: expect.any(String) },
    })
  })

  it('wires both channels through registerIpcHandlers', () => {
    type Listener = (event: { senderFrame: { url: string } | null }, payload?: unknown) => unknown
    const listeners = new Map<string, Listener>()
    const ipcMain = {
      handle: (channel: string, listener: Listener) => listeners.set(channel, listener),
    }
    registerIpcHandlers(
      ipcMain as unknown as Parameters<typeof registerIpcHandlers>[0],
      { navigationTargets, onboarding, model: {} } as unknown as IpcHandlerOptions,
    )

    const record = listeners.get(IPC_CHANNELS.onboardingRecord)
    const exportLog = listeners.get(IPC_CHANNELS.onboardingExport)
    if (!record || !exportLog) throw new Error('onboarding channels were not registered')
    const event = { senderFrame: { url: appFileUrl } }
    expect(record(event, { eventName: 'first_proposal' })).toEqual({
      ok: true,
      data: { recorded: true },
    })
    const result = exportLog(event) as { ok: true; data: { count: number } }
    expect(result.ok && result.data.count).toBe(1)
  })
})
