// Deterministic proof of the shared runner's mechanics: one recorded pass per
// case, controls that must make learning cases fail, no retry, and an artifact
// that names every assertion. The stub model proves plumbing only, never
// learning.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ModelClient } from '../src/main/model/model-client'
import { type Assertion, assertion, runSuite } from './runner.ts'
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
    expect(report.runs).toHaveLength(12)
    expect(report.runs.every((run) => run.passed)).toBe(true)
    // Five learning cases, once under each of two controls.
    expect(report.controls).toHaveLength(10)
    expect(report.controls.every((control) => control.passed && !control.observed)).toBe(true)
    // Every case and control ran once; the stub made 29 calls, so none was re-run to green.
    expect(stub.calls()).toBe(29)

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
      configuration: { model: 'stub', temperature: 0 },
    })
    expect(report.configuration).toEqual({ model: 'stub', temperature: 0 })
    expect(report.controls[0]).toMatchObject({
      control: 'noop',
      case: 'always-passes',
      observed: true,
      passed: false,
    })
    expect(report.passed).toBe(false)
  })

  it('does not accept a throw or an unrelated failure as control evidence', async () => {
    const makeCase = (id: string, underControl: () => Assertion[]) => ({
      id,
      kind: 'learning' as const,
      description: 'a control must break the named claim',
      learningAssertions: ['learning'],
      run: async (context: { control?: string }) =>
        context.control ? underControl() : [assertion('learning', true)],
    })
    const report = await runSuite<{ control?: string }>({
      cases: [
        makeCase('throws', () => {
          throw new Error('transient')
        }),
        makeCase('unrelated', () => [assertion('learning', true), assertion('unrelated', false)]),
        makeCase('named', () => [assertion('learning', false)]),
      ],
      controls: [{ id: 'control', description: 'breaks only the named claim' }],
      createContext: async (controlId) => ({
        context: controlId === undefined ? {} : { control: controlId },
        dispose: () => {},
      }),
      outFile: 'test-results/eval/runner-test-controls.json',
    })
    expect(report.controls.find((run) => run.case === 'throws')).toMatchObject({ passed: false })
    expect(report.controls.find((run) => run.case === 'unrelated')).toMatchObject({
      passed: false,
      otherFailures: ['unrelated'],
    })
    expect(report.controls.find((run) => run.case === 'named')).toMatchObject({
      passed: true,
      failedLearningAssertions: ['learning'],
    })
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
