// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LoopStatus } from '../../shared/agent-loop'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { handleLoopRunNow, handleLoopStatus, handleSettingsSet } from '../ipc'
import type { NavigationTargets } from '../security'

const appFileUrl = pathToFileURL('C:/app/out/renderer/index.html').toString()
const navigationTargets: NavigationTargets = { appFileUrl, devServerUrl: undefined }

const status = (overrides: Partial<LoopStatus> = {}): LoopStatus => ({
  enabled: true,
  intervalMinutes: 60,
  lastRunTs: 1_000_000_000_000,
  nextRunTs: 1_000_000_000_000 + 3_600_000,
  running: false,
  currentStep: null,
  lastOk: true,
  lastSteps: [{ name: 'sources', ok: true, ms: 12, note: 'sources 3' }],
  ...overrides,
})

describe('loop IPC handlers', () => {
  it('answers status for the trusted sender only, with a valid payload', () => {
    const agentLoop = { status: () => status(), runNow: () => true }
    const ok = handleLoopStatus({
      senderUrl: appFileUrl,
      payload: {},
      navigationTargets,
      agentLoop,
    })
    expect(ok).toMatchObject({ ok: true, data: { intervalMinutes: 60 } })
    if (ok.ok) expect(ok.data.lastSteps[0]?.name).toBe('sources')

    expect(
      handleLoopStatus({
        senderUrl: 'https://example.invalid/',
        payload: {},
        navigationTargets,
        agentLoop,
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNTRUSTED_SENDER' } })

    expect(
      handleLoopStatus({
        senderUrl: appFileUrl,
        payload: { surprise: true },
        navigationTargets,
        agentLoop,
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })
  })

  it('returns the run-now claim result and refuses while a pass runs', () => {
    const runNow = vi.fn(() => false)
    const refused = handleLoopRunNow({
      senderUrl: appFileUrl,
      payload: {},
      navigationTargets,
      agentLoop: { status: () => status({ running: true }), runNow },
    })
    expect(refused).toEqual({ ok: true, data: { started: false } })
    expect(runNow).toHaveBeenCalledTimes(1)

    const started = handleLoopRunNow({
      senderUrl: appFileUrl,
      payload: {},
      navigationTargets,
      agentLoop: { status: () => status(), runNow: () => true },
    })
    expect(started).toEqual({ ok: true, data: { started: true } })

    expect(
      handleLoopRunNow({
        senderUrl: null,
        payload: {},
        navigationTargets,
        agentLoop: { status: () => status(), runNow: () => true },
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNTRUSTED_SENDER' } })
  })
})

describe('settings promotion of agent_loop_minutes', () => {
  const directories: string[] = []
  const handles: DatabaseHandle[] = []
  afterEach(() => {
    for (const handle of handles.splice(0)) handle.close()
    for (const directory of directories.splice(0))
      rmSync(directory, { recursive: true, force: true })
  })

  const freshDb = (): DatabaseHandle => {
    const dir = mkdtempSync(join(tmpdir(), 'nexuus-loop-ipc-'))
    directories.push(dir)
    const database = openDatabase(join(dir, 'app'))
    handles.push(database)
    return database
  }

  it('accepts the interval choice through settings:set', () => {
    const database = freshDb()
    const result = handleSettingsSet({
      senderUrl: appFileUrl,
      payload: { key: 'agent_loop_minutes', value: 30 },
      navigationTargets,
      database,
    })
    expect(result).toMatchObject({
      ok: true,
      data: { key: 'agent_loop_minutes', value: 30 },
    })
  })

  it('still refuses inert keys and values outside the choice list', () => {
    const database = freshDb()
    const inert = handleSettingsSet({
      senderUrl: appFileUrl,
      payload: { key: 'autonomy', value: true },
      navigationTargets,
      database,
    })
    expect(inert).toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })

    const outside = handleSettingsSet({
      senderUrl: appFileUrl,
      payload: { key: 'agent_loop_minutes', value: 45 },
      navigationTargets,
      database,
    })
    expect(outside).toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })
  })
})
