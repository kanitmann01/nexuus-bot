// Binds the generic runner to the Nexuus scenarios and control modes.
import type { ModelClient } from '../src/main/model/model-client'
import { type EvalCase, runSuite, type SuiteReport } from './runner.ts'
import { createRuntime, type EvalMode, type EvalRuntime } from './runtime.ts'
import { evalCases, evalControls } from './scenarios.ts'

export const modeFor = (controlId?: string): EvalMode =>
  controlId === 'empty-store'
    ? 'empty-store'
    : controlId === 'learning-disabled'
      ? 'learning-disabled'
      : 'recorded'

export const runLearningSuite = (options: {
  readonly outFile: string
  readonly makeProvider: (
    ledger: ReturnType<typeof import('../src/main/model/model-call-ledger').createModelCallLedger>,
  ) => ModelClient
  readonly recordedAt?: string
  readonly configuration?: Readonly<Record<string, unknown>>
  /** Cases only the real-model eval runs (#257 agent tools); the stub runner keeps the rest. */
  readonly extraCases?: readonly EvalCase<EvalRuntime>[] | undefined
}): Promise<SuiteReport> =>
  runSuite<EvalRuntime>({
    cases: [...evalCases, ...(options.extraCases ?? [])],
    controls: evalControls,
    createContext: async (controlId) => {
      const lease = await createRuntime({
        mode: modeFor(controlId),
        makeProvider: options.makeProvider,
      })
      return { context: lease.runtime, dispose: lease.dispose }
    },
    outFile: options.outFile,
    ...(options.recordedAt === undefined ? {} : { recordedAt: options.recordedAt }),
    ...(options.configuration === undefined ? {} : { configuration: options.configuration }),
  })
