// Deterministic proof of the shared runner's mechanics: one recorded pass per
// case, controls that must make learning cases fail, no retry, and an artifact
// that names every assertion. The stub model proves plumbing only, never
// learning.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ModelClient } from '../src/main/model/model-client'
import { assertion, runSuite } from './runner.ts'
import { createStubModel } from './stub-model.ts'
import { runLearningSuite } from './suite.ts'

const countingStub = (): { model: ModelClient; calls: () => number } => {
  const stub = createStubModel()
  let calls = 0
  return {
    model: {
      chat: stub.chat,
      stream: (question, signal, onActivity) => {
        calls += 1
        if (!stub.stream) throw new Error('the stub must stream')
        return stub.stream(question, signal, onActivity)
      },
    },
    calls: () => calls,
  }
}

describe('the shared eval runner', () => {
  it('runs every case once, proves both controls, and writes each assertion', async () => {
    const stub = countingStub()
    const outFile = 'test-results/eval/runner-test-report.json'
    const report = await runLearningSuite({
      outFile,
      makeProvider: () => stub.model,
      recordedAt: '2026-12-09T00:00:00.000Z',
    })

    expect(report.passed).toBe(true)
    expect(report.runs).toHaveLength(7)
    expect(report.runs.every((run) => run.passed)).toBe(true)
    // Three learning cases, once under each of two controls.
    expect(report.controls).toHaveLength(6)
    expect(report.controls.every((control) => control.passed && !control.observed)).toBe(true)
    // Seven baseline cases plus six control runs: no case was re-run to green.
    expect(stub.calls()).toBe(13)

    const written = JSON.parse(readFileSync(outFile, 'utf8')) as {
      recordedAt: string
      runs: { assertions: { id: string; ok: boolean }[] }[]
    }
    expect(written.recordedAt).toBe('2026-12-09T00:00:00.000Z')
    expect(written.runs.flatMap((run) => run.assertions).every((item) => item.ok)).toBe(true)
  })

  it('reports a control that does not break the case as a failed control', async () => {
    const report = await runSuite<Record<string, never>>({
      cases: [
        {
          id: 'always-passes',
          kind: 'learning',
          description: 'a case a no-op control cannot break',
          run: async () => [assertion('always', true)],
        },
      ],
      controls: [{ id: 'noop', description: 'changes nothing' }],
      createContext: async () => ({ context: {}, dispose: () => {} }),
      outFile: 'test-results/eval/runner-test-noop.json',
    })
    expect(report.controls[0]).toMatchObject({
      control: 'noop',
      case: 'always-passes',
      observed: true,
      passed: false,
    })
    expect(report.passed).toBe(false)
  })

  it('records a thrown case as one failed assertion instead of aborting the suite', async () => {
    const report = await runSuite<Record<string, never>>({
      cases: [
        {
          id: 'boom',
          kind: 'mechanics',
          description: 'throws',
          run: async () => {
            throw new Error('nope')
          },
        },
      ],
      createContext: async () => ({ context: {}, dispose: () => {} }),
      outFile: 'test-results/eval/runner-test-threw.json',
    })
    expect(report.runs[0]?.passed).toBe(false)
    expect(report.runs[0]?.assertions[0]).toMatchObject({
      id: 'boom:threw',
      ok: false,
      actual: 'nope',
    })
  })
})
