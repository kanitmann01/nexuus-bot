// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loopStatusSchema } from '../../shared/agent-loop'
import { createActivityRecorder, listActivity } from '../activity/activity-store'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { getSetting, setSetting } from '../database/settings-repository'
import { AgentLoop, type AgentLoopStep, LOOP_LAST_RUN_KEY } from './agent-loop'
import { createSourcesStep } from './sources-step'

const directories: string[] = []
const handles: DatabaseHandle[] = []

const freshDb = (): DatabaseHandle => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-agent-loop-'))
  directories.push(dir)
  const database = openDatabase(join(dir, 'app'))
  handles.push(database)
  return database
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

interface Harness {
  loop: AgentLoop
  database: DatabaseHandle
  setNow: (value: number) => void
  fireStartup: () => void
  fireWake: () => void
  startupMs: () => number
  wakeMs: () => number
  calls: string[]
}

const step = (
  harness: { calls: string[] },
  name: string,
  order: number,
  run?: AgentLoopStep['run'],
): AgentLoopStep => ({
  name,
  order,
  run: async () => {
    harness.calls.push(name)
    return run ? run({ now: 0 }) : { done: name }
  },
})

const makeLoop = (steps: AgentLoopStep[], seedNow = 1_000_000_000_000): Harness => {
  const database = freshDb()
  const calls: string[] = []
  let now = seedNow
  let startupFn: (() => void) | null = null
  let startupDelay = -1
  let wakeFn: (() => void) | null = null
  let wakeInterval = -1
  const harness: Harness = {
    database,
    calls,
    setNow: (value) => {
      now = value
    },
    fireStartup: () => startupFn?.(),
    fireWake: () => wakeFn?.(),
    startupMs: () => startupDelay,
    wakeMs: () => wakeInterval,
    loop: null as unknown as AgentLoop,
  }
  harness.loop = new AgentLoop({
    database,
    activity: createActivityRecorder({ database }),
    clock: () => now,
    steps,
    setTimer: (fn, ms) => {
      wakeFn = fn
      wakeInterval = ms
      return 1 as never
    },
    clearTimer: () => {},
    scheduleTimeout: (fn, ms) => {
      startupFn = fn
      startupDelay = ms
      return 2 as never
    },
    clearTimeoutTimer: () => {},
  })
  return harness
}

describe('agent loop ticker', () => {
  it('runs a startup pass about five seconds after start, in declared order', async () => {
    const calls: string[] = []
    const harness = makeLoop([step({ calls }, 'recommend', 200), step({ calls }, 'sources', 100)])
    // Registration order is reversed on purpose: declared order must win.
    harness.loop.start()
    expect(harness.startupMs()).toBe(5_000)
    expect(harness.wakeMs()).toBe(60_000)
    expect(calls).toEqual([])
    harness.fireStartup()
    await flush()
    expect(calls).toEqual(['sources', 'recommend'])
    const status = harness.loop.status()
    expect(loopStatusSchema.parse(status)).toEqual(status)
    expect(status.lastSteps.map((row) => row.name)).toEqual(['sources', 'recommend'])
    expect(status.lastRunTs).toBe(1_000_000_000_000)
    harness.loop.stop()
  })

  it('runs a due pass on wake and skips one that is not due', async () => {
    const calls: string[] = []
    const harness = makeLoop([step({ calls }, 'sources', 100)])
    harness.loop.start()
    harness.fireStartup()
    await flush()
    expect(calls).toEqual(['sources'])

    harness.fireWake()
    await flush()
    expect(calls).toEqual(['sources'])

    harness.setNow(1_000_000_000_000 + 3_600_000)
    harness.fireWake()
    await flush()
    expect(calls).toEqual(['sources', 'sources'])
    expect(harness.loop.status().nextRunTs).toBe(1_000_000_000_000 + 7_200_000)
    harness.loop.stop()
  })

  it('stops scheduled passes at zero minutes and flips back without restart', async () => {
    const calls: string[] = []
    const harness = makeLoop([step({ calls }, 'sources', 100)])
    setSetting(harness.database, 'agent_loop_minutes', '0', new Date(1_000_000_000_000))
    harness.loop.start()
    harness.fireStartup()
    harness.fireWake()
    await flush()
    expect(calls).toEqual([])
    expect(harness.loop.status().enabled).toBe(false)
    expect(harness.loop.status().nextRunTs).toBeNull()

    setSetting(harness.database, 'agent_loop_minutes', '30', new Date(1_000_000_000_000))
    harness.fireWake()
    await flush()
    expect(calls).toEqual(['sources'])
    expect(harness.loop.status().intervalMinutes).toBe(30)
    harness.loop.stop()
  })
})

describe('agent loop passes', () => {
  it('refuses Run now while a pass runs and starts one on demand otherwise', async () => {
    const calls: string[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const harness = makeLoop([
      step({ calls }, 'sources', 100, async () => {
        await gate
        return { sources: 3 }
      }),
    ])
    expect(harness.loop.runNow()).toBe(true)
    expect(harness.loop.status().running).toBe(true)
    expect(harness.loop.runNow()).toBe(false)
    release()
    await flush()
    expect(harness.loop.status().running).toBe(false)
    expect(harness.loop.runNow()).toBe(true)
    await flush()
    expect(calls).toEqual(['sources', 'sources'])
  })

  it('isolates a throwing step: trail rows say so and later steps still run', async () => {
    const calls: string[] = []
    const harness = makeLoop([
      step({ calls }, 'before', 100),
      step({ calls }, 'boom', 150, () => {
        throw new Error('kaput')
      }),
      step({ calls }, 'after', 200),
    ])
    const rows = await harness.loop.runPass()
    expect(rows.map((row) => [row.name, row.ok])).toEqual([
      ['before', true],
      ['boom', false],
      ['after', true],
    ])
    expect(rows[1]?.note).toContain('kaput')
    expect(calls).toEqual(['before', 'boom', 'after'])

    const trail = listActivity(harness.database.sqlite, {
      kind: 'Agent',
      showRoutine: true,
      limit: 50,
    })
    const failed = trail.rows.filter((row) => row.action === 'step-failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({ target: 'boom', status: 'error', routine: false })
    const passes = trail.rows.filter((row) => row.action === 'pass')
    expect(passes).toHaveLength(1)
    expect(passes[0]).toMatchObject({ routine: true, status: 'failed' })
    expect(passes[0]?.detailCode).toContain('before ok 0ms')
    expect(passes[0]?.detailCode).toContain('boom failed 0ms')
    expect(passes[0]?.detailCode).toContain('after ok 0ms')
    expect(harness.loop.status().lastOk).toBe(true)
  })

  it('persists the latch so a reconstructed loop keeps the interval', async () => {
    const calls: string[] = []
    const harness = makeLoop([step({ calls }, 'sources', 100)])
    await harness.loop.runPass()
    const stored = getSetting(harness.database, LOOP_LAST_RUN_KEY)
    expect(stored).toBe(new Date(1_000_000_000_000).toISOString())

    const rebuilt = new AgentLoop({
      database: harness.database,
      clock: () => 1_000_000_000_000 + 120_000,
      steps: [step({ calls }, 'sources', 100)],
    })
    const status = rebuilt.status()
    expect(status.lastRunTs).toBe(1_000_000_000_000)
    expect(status.nextRunTs).toBe(1_000_000_000_000 + 3_600_000)
    expect(status.lastSteps).toEqual([])
  })

  it('records no model call for a pass', async () => {
    const calls: string[] = []
    const harness = makeLoop([step({ calls }, 'sources', 100)])
    await harness.loop.runPass()
    const row = harness.database.sqlite
      .prepare('SELECT count(*) AS count FROM model_calls')
      .get() as { count: number }
    expect(row.count).toBe(0)
  })
})

describe('sources step', () => {
  it('polls every source through pollAll and reports the row count', async () => {
    const fakeRow = {
      id: 'mail' as const,
      state: 'fresh' as const,
      lastReadAt: 1,
      sourceAt: 1,
      fileName: null,
      note: '',
    }
    const stepUnderTest = createSourcesStep({
      pollAll: async () => [fakeRow, fakeRow, fakeRow],
    })
    expect(stepUnderTest.name).toBe('sources')
    expect(stepUnderTest.order).toBe(100)
    expect(await stepUnderTest.run({ now: 0 })).toEqual({ sources: 3 })
  })
})

describe('agent loop module shape', () => {
  it('imports no model client anywhere in the loop modules', () => {
    const here = new URL('.', import.meta.url)
    const files = [
      'agent-loop.ts',
      'interval-due.ts',
      'sources-step.ts',
      'recommend-step.ts',
      'digest-step.ts',
      'brief-candidates.ts',
    ]
    for (const file of files) {
      const source = readFileSync(new URL(file, here), 'utf8')
      expect(source, file).not.toContain('model-client')
      expect(source, file).not.toContain('ModelClient')
      expect(source, file).not.toContain('.chat(')
    }
  })
})
