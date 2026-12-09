// The shared headless eval engine. It knows nothing about Nexuus: a suite
// supplies cases, controls and a context factory, and the engine runs every
// case exactly once (no retry-to-green), records each assertion, and proves
// that each control makes the learning cases fail.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface Assertion {
  readonly id: string
  readonly ok: boolean
  readonly expected?: unknown
  readonly actual?: unknown
}

export type CaseKind = 'mechanics' | 'learning'

export interface EvalCase<Context> {
  readonly id: string
  readonly kind: CaseKind
  readonly description: string
  run(context: Context): Promise<readonly Assertion[]>
}

export interface Control {
  readonly id: string
  readonly description: string
}

export interface ContextLease<Context> {
  readonly context: Context
  dispose(): void | Promise<void>
}

export interface RunSuiteOptions<Context> {
  readonly cases: readonly EvalCase<Context>[]
  readonly controls?: readonly Control[]
  /** `controlId` is undefined for the recorded baseline run. */
  readonly createContext: (controlId?: string) => Promise<ContextLease<Context>>
  readonly outFile: string
  readonly recordedAt?: string
}

export interface CaseRun {
  readonly case: string
  readonly kind: CaseKind
  readonly control?: string
  readonly assertions: readonly Assertion[]
  readonly passed: boolean
}

export interface ControlRun {
  readonly control: string
  readonly case: string
  /** True when the control made the case fail, which is what a control must do. */
  readonly passed: boolean
  /** Whether the case passed under the control (an unexpected pass breaks it). */
  readonly observed: boolean
}

export interface SuiteReport {
  readonly recordedAt: string
  readonly runs: readonly CaseRun[]
  readonly controls: readonly ControlRun[]
  readonly passed: boolean
}

export const assertion = (
  id: string,
  ok: boolean,
  expected?: unknown,
  actual?: unknown,
): Assertion =>
  ok
    ? { id, ok }
    : {
        id,
        ok,
        ...(expected === undefined ? {} : { expected }),
        ...(actual === undefined ? {} : { actual }),
      }

/** Structural equality, so a list order or a nested value is part of the pin. */
export const equals = (id: string, expected: unknown, actual: unknown): Assertion =>
  assertion(id, JSON.stringify(expected) === JSON.stringify(actual), expected, actual)

const passed = (assertions: readonly Assertion[]): boolean =>
  assertions.length > 0 && assertions.every((item) => item.ok)

const runOnce = async <Context>(
  evalCase: EvalCase<Context>,
  lease: ContextLease<Context>,
  controlId?: string,
): Promise<CaseRun> => {
  let assertions: readonly Assertion[]
  try {
    assertions = await evalCase.run(lease.context)
  } catch (error) {
    assertions = [
      {
        id: `${evalCase.id}:threw`,
        ok: false,
        actual: error instanceof Error ? error.message : String(error),
      },
    ]
  }
  return {
    case: evalCase.id,
    kind: evalCase.kind,
    ...(controlId === undefined ? {} : { control: controlId }),
    assertions,
    passed: passed(assertions),
  }
}

/**
 * Runs the baseline once per case, then every learning case once under each
 * control. A control passes only when the case it guards fails; a suite passes
 * only when every baseline case and every control does.
 */
export const runSuite = async <Context>(
  options: RunSuiteOptions<Context>,
): Promise<SuiteReport> => {
  const runs: CaseRun[] = []
  for (const evalCase of options.cases) {
    const lease = await options.createContext()
    try {
      runs.push(await runOnce(evalCase, lease))
    } finally {
      await lease.dispose()
    }
  }
  const controls: ControlRun[] = []
  for (const control of options.controls ?? []) {
    for (const evalCase of options.cases.filter((item) => item.kind === 'learning')) {
      const lease = await options.createContext(control.id)
      try {
        const run = await runOnce(evalCase, lease, control.id)
        controls.push({
          control: control.id,
          case: evalCase.id,
          passed: !run.passed,
          observed: run.passed,
        })
      } finally {
        await lease.dispose()
      }
    }
  }
  const report: SuiteReport = {
    recordedAt: options.recordedAt ?? new Date().toISOString(),
    runs,
    controls,
    passed: runs.every((run) => run.passed) && controls.every((run) => run.passed),
  }
  mkdirSync(dirname(options.outFile), { recursive: true })
  writeFileSync(options.outFile, `${JSON.stringify(report, null, 2)}\n`)
  return report
}
