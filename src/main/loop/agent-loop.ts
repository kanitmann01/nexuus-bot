import type { LoopStatus, LoopStepRow } from '../../shared/agent-loop'
import { type ActivityRecorder, recordSafely } from '../activity/activity-store'
import type { DatabaseHandle } from '../database/database'
import { getSetting, setSetting } from '../database/settings-repository'
import { intervalDue, latchEpochMs } from './interval-due'

/**
 * The supervised agent loop: a timer-injected ticker in main, following the
 * SourceWatch timer idiom. It wakes every 60 s, runs a first pass about 5 s
 * after start when the interval is on, then a pass whenever the owner
 * interval has elapsed since the `loop:last_run_at` meta latch. The
 * interval is read fresh at every due evaluation, so a settings flip acts
 * without a restart.
 *
 * One pass at a time runs in this process: a timed pass and a manual Run
 * now share the single in-process claim, and Run now refuses (returns
 * false) while a pass runs. There is no cross-process lock: Nexuus main is
 * one process per data folder, matching the MailWatch and SourceWatch
 * single-flight precedent. Recorded deviation from Agent Desk's lock file.
 *
 * Steps run in declared order, isolated: a throwing step writes one
 * non-routine Agent trail row naming it and later steps still run. A
 * completed pass writes one routine Agent row. Nothing here calls a model.
 */

/** Wake cadence: the ticker checks due-ness once a minute. */
export const LOOP_WAKE_MS = 60_000
/** The startup pass runs about this long after start, not an hour later. */
export const LOOP_STARTUP_DELAY_MS = 5_000
/** The meta latch holding the last pass time, as an ISO string. */
export const LOOP_LAST_RUN_KEY = 'loop:last_run_at'
const DEFAULT_MINUTES = 60
const MAX_NOTE = 200

export type AgentLoopStepOutcome =
  | string
  | Readonly<Record<string, string | number | boolean>>
  | { readonly ok?: boolean; readonly note?: string }
  | undefined

export interface AgentLoopStep {
  readonly name: string
  readonly order: number
  readonly enabled?: (() => boolean) | undefined
  readonly run: (context: {
    readonly now: number
  }) => Promise<AgentLoopStepOutcome> | AgentLoopStepOutcome
}

type TimerHandle = ReturnType<typeof setInterval>
type TimeoutHandle = ReturnType<typeof setTimeout>

export interface AgentLoopOptions {
  readonly database: Pick<DatabaseHandle, 'orm'>
  /** Epoch ms; injected so tests never read the wall clock. */
  readonly clock?: (() => number) | undefined
  readonly activity?: ActivityRecorder | undefined
  readonly steps?: readonly AgentLoopStep[] | undefined
  /** Fired after a completed pass reaches the trail; main pushes loop:changed. */
  readonly onPassComplete?: (() => void) | undefined
  /** Recurring wake timer, SourceWatch style. */
  readonly setTimer?: ((fn: () => void, ms: number) => TimerHandle) | undefined
  readonly clearTimer?: ((handle: TimerHandle) => void) | undefined
  /** One-shot timer for the startup pass. */
  readonly scheduleTimeout?: ((fn: () => void, ms: number) => TimeoutHandle) | undefined
  readonly clearTimeoutTimer?: ((handle: TimeoutHandle) => void) | undefined
  readonly wakeMs?: number | undefined
  readonly startupDelayMs?: number | undefined
  /** Interval minutes override for tests; production reads the setting. */
  readonly intervalMinutes?: (() => number) | undefined
}

const noteText = (outcome: AgentLoopStepOutcome): string => {
  if (outcome === undefined || outcome === null) return ''
  if (typeof outcome === 'string') return outcome.slice(0, MAX_NOTE)
  const record = outcome as Readonly<Record<string, unknown>>
  if (typeof record.note === 'string' && Object.keys(record).length <= 2) {
    return record.note.slice(0, MAX_NOTE)
  }
  return Object.entries(record)
    .filter(([key]) => key !== 'ok')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key} ${String(value)}`)
    .join(', ')
    .slice(0, MAX_NOTE)
}

const outcomeOk = (outcome: AgentLoopStepOutcome): boolean => {
  if (outcome !== null && typeof outcome === 'object' && 'ok' in outcome) {
    return outcome.ok !== false
  }
  return true
}

const errorText = (error: unknown): string => {
  const name = error instanceof Error ? error.name : 'Error'
  const message = error instanceof Error ? error.message : String(error)
  return `${name}: ${message}`.slice(0, MAX_NOTE)
}

export class AgentLoop {
  private running = false
  private started = false
  private currentStep: string | null = null
  private lastOk: boolean | null = null
  private lastSteps: LoopStepRow[] = []
  private lastRunTs: number | null = null
  private wakeHandle: TimerHandle | null = null
  private startupHandle: TimeoutHandle | null = null

  constructor(private readonly options: AgentLoopOptions) {}

  /** The configured interval in minutes, read at evaluation time; 0 is off. */
  minutes(): number {
    if (this.options.intervalMinutes !== undefined) {
      const value = Math.trunc(this.options.intervalMinutes())
      return Number.isFinite(value) && value > 0 ? value : 0
    }
    let raw: string | null
    try {
      raw = getSetting(this.options.database, 'agent_loop_minutes')
    } catch {
      return DEFAULT_MINUTES
    }
    if (raw === null) return DEFAULT_MINUTES
    const parsed = Number.parseInt(raw, 10)
    if (Number.isNaN(parsed)) return DEFAULT_MINUTES
    return Math.max(parsed, 0)
  }

  private latchIso(): string | null {
    try {
      return getSetting(this.options.database, LOOP_LAST_RUN_KEY)
    } catch {
      return null
    }
  }

  private writeLatch(atMs: number): void {
    try {
      setSetting(
        this.options.database,
        LOOP_LAST_RUN_KEY,
        new Date(atMs).toISOString(),
        new Date(atMs),
      )
    } catch {
      // A latch write failure must not fail a completed pass.
    }
  }

  private clock(): number {
    return this.options.clock?.() ?? Date.now()
  }

  status(): LoopStatus {
    const minutes = this.minutes()
    const latchMs = latchEpochMs(this.latchIso())
    const lastRunTs = this.lastRunTs ?? latchMs
    let nextRunTs: number | null = null
    if (minutes !== 0) {
      const base = latchMs ?? this.lastRunTs ?? this.clock()
      nextRunTs = Math.trunc(base + minutes * 60_000)
    }
    return {
      enabled: minutes !== 0,
      intervalMinutes: minutes,
      lastRunTs: lastRunTs === null ? null : Math.trunc(lastRunTs),
      nextRunTs,
      running: this.running,
      currentStep: this.currentStep,
      lastOk: this.lastOk,
      lastSteps: this.lastSteps.map((row) => ({ ...row })),
    }
  }

  /** Opens the ticker; a second call while open does nothing. */
  start(): void {
    if (this.started) return
    this.started = true
    const scheduleTimeout =
      this.options.scheduleTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
    this.startupHandle = scheduleTimeout(() => {
      this.startupHandle = null
      if (!this.started) return
      if (this.minutes() !== 0) void this.runPass()
    }, this.options.startupDelayMs ?? LOOP_STARTUP_DELAY_MS)
    const setTimer = this.options.setTimer ?? ((fn: () => void, ms: number) => setInterval(fn, ms))
    this.wakeHandle = setTimer(() => this.tick(), this.options.wakeMs ?? LOOP_WAKE_MS)
  }

  /** Stops the ticker. A pass already running is left to settle. */
  stop(): void {
    this.started = false
    const clearTimer = this.options.clearTimer ?? ((handle: TimerHandle) => clearInterval(handle))
    if (this.wakeHandle !== null) clearTimer(this.wakeHandle)
    this.wakeHandle = null
    const clearTimeoutTimer =
      this.options.clearTimeoutTimer ?? ((handle: TimeoutHandle) => clearTimeout(handle))
    if (this.startupHandle !== null) clearTimeoutTimer(this.startupHandle)
    this.startupHandle = null
  }

  private tick(): void {
    if (!this.started) return
    const minutes = this.minutes()
    if (minutes === 0) return
    const now = this.clock()
    const due = intervalDue(this.latchIso(), minutes, now)
    if (due.storeIso !== null && !due.due) {
      try {
        setSetting(this.options.database, LOOP_LAST_RUN_KEY, due.storeIso, new Date(now))
      } catch {
        // Seeding is best effort; the pass below still runs when due.
      }
    }
    if (due.due) void this.runPass()
  }

  /**
   * Starts one pass now under the shared claim. Returns false, and starts
   * nothing, while a pass is already running. The claim is taken
   * synchronously, so the answer is exact at return time.
   */
  runNow(): boolean {
    if (this.running) return false
    void this.runPass()
    return true
  }

  /**
   * Runs one pass synchronously to completion: every enabled step in
   * declared order, isolated. A call while a pass runs skips outright and
   * reports the refusal as its only row, changing nothing else.
   */
  async runPass(): Promise<LoopStepRow[]> {
    if (this.running) {
      return [
        {
          name: 'pass',
          ok: false,
          ms: 0,
          note: 'Another pass is already running.',
        },
      ]
    }
    this.running = true
    const startedAt = this.clock()
    try {
      const results = await this.runSteps(startedAt)
      this.lastSteps = results
      this.lastRunTs = startedAt
      this.writeLatch(startedAt)
      recordSafely(this.options.activity, {
        kind: 'Agent',
        action: 'pass',
        target: 'agent-loop',
        status: results.every((row) => row.ok) ? 'ok' : 'failed',
        detailCode:
          results.map((row) => `${row.name} ${row.ok ? 'ok' : 'failed'} ${row.ms}ms`).join(', ') ||
          'no steps ran',
        routine: true,
        ts: startedAt,
      })
      try {
        this.options.onPassComplete?.()
      } catch {
        // A push failure never fails a completed pass.
      }
      return results
    } finally {
      this.running = false
      this.currentStep = null
    }
  }

  private async runSteps(startedAt: number): Promise<LoopStepRow[]> {
    const steps = [...(this.options.steps ?? [])].sort((a, b) => a.order - b.order)
    const results: LoopStepRow[] = []
    for (const step of steps) {
      const stepStarted = this.clock()
      let enabled = true
      try {
        enabled = step.enabled?.() ?? true
      } catch (error) {
        const row: LoopStepRow = {
          name: step.name,
          ok: false,
          ms: Math.max(0, this.clock() - stepStarted),
          note: errorText(error),
        }
        results.push(row)
        this.lastOk = false
        recordSafely(this.options.activity, {
          kind: 'Agent',
          action: 'step-failed',
          target: step.name,
          status: 'error',
          detailCode: row.note,
          ts: startedAt,
        })
        continue
      }
      if (!enabled) continue
      this.currentStep = step.name
      let ok = false
      try {
        const outcome = await step.run({ now: startedAt })
        ok = outcomeOk(outcome)
        results.push({
          name: step.name,
          ok,
          ms: Math.max(0, this.clock() - stepStarted),
          note: noteText(outcome),
        })
      } catch (error) {
        const row: LoopStepRow = {
          name: step.name,
          ok: false,
          ms: Math.max(0, this.clock() - stepStarted),
          note: errorText(error),
        }
        results.push(row)
        recordSafely(this.options.activity, {
          kind: 'Agent',
          action: 'step-failed',
          target: step.name,
          status: 'error',
          detailCode: row.note,
          ts: startedAt,
        })
      } finally {
        this.currentStep = null
        this.lastOk = ok
      }
    }
    return results
  }
}
