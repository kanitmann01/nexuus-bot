import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BriefIpcResult, BriefNarrativeIpcResult } from '../../shared/ipc-contract'
import { DeskView } from './desk-view'
import { notifyInboxChanged } from './inbox-refresh'

const advance = {
  queued: [['start', 'reading']],
  reading: [
    ['fail', 'settled'],
    ['succeed', 'writing'],
  ],
  writing: [['finish', 'settled']],
  settled: [],
} as const
const changes = ['inbox', 'loop'] as const
type Phase = keyof typeof advance
type Step = (typeof advance)[Phase][number][0] | (typeof changes)[number]

function* traces(phase: Phase, remaining: number): Generator<Step[]> {
  if (phase === 'settled') {
    yield []
    return
  }
  for (const [step, next] of advance[phase]) {
    for (const rest of traces(next, remaining)) yield [step, ...rest]
  }
  if (remaining > 0) {
    for (const change of changes) {
      for (const rest of traces(phase, remaining - 1)) yield [change, ...rest]
    }
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

function controlledDesk() {
  let revision = 0
  const loops = new Set<() => void>()
  const reads: Array<(success: boolean) => void> = []
  const getBrief = () => {
    const unreadCount = revision
    return new Promise<BriefIpcResult>((resolve) => {
      reads.push((success) => {
        if (!success) return resolve({ ok: false, error: { code: 'INTERNAL', message: 'failed' } })
        resolve({
          ok: true,
          data: {
            generatedAt: 1_772_611_200_000 + unreadCount * 3_600_000,
            workbook: { status: 'missing', reason: 'file_missing', expectedPath: 'workbook.csv' },
            inbox: { unreadCount, items: [] },
          },
        })
      })
    })
  }
  let finish!: () => void
  const summary = new Promise<BriefNarrativeIpcResult>((resolve) => {
    finish = () =>
      resolve({
        ok: true,
        data: {
          status: 'ok',
          text: 'Result of Retry',
          manifest: [],
          call: { id: 'fake', purpose: 'brief' },
        },
      })
  })
  const getBriefNarrative = vi.fn(() => summary)
  const onLoopChanged = (fn: () => void) => {
    loops.add(fn)
    return () => loops.delete(fn)
  }
  vi.stubGlobal('desk', { getBrief, getBriefNarrative, onLoopChanged })
  return {
    reads,
    getBriefNarrative,
    finish,
    get revision() {
      return revision
    },
    change(step: Step) {
      revision++
      if (step === 'inbox') notifyInboxChanged()
      else if (step === 'loop') for (const fn of loops) fn()
      else throw new Error(`Expected a source notification, got ${step}`)
    },
    async reply(success: boolean) {
      const respond = reads.shift()
      if (!respond) throw new Error('The Desk skipped a requested read')
      await act(async () => respond(success))
    },
  }
}

async function replay(trace: Step[]) {
  const desk = controlledDesk()
  render(<DeskView />)
  await desk.reply(false)
  const start = trace.indexOf('start')
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    for (const event of trace.slice(0, start)) desk.change(event)
  })
  const initialRevision = desk.revision
  for (const step of trace.slice(start + 1)) {
    if (step === 'fail') {
      await desk.reply(false)
      expect(screen.getByRole('alert')).toHaveTextContent(/could not be loaded/)
    } else if (step === 'succeed') {
      await desk.reply(true)
      expect(screen.getByRole('status')).toHaveTextContent(/I looked again at/)
      expect(screen.getByText(`${initialRevision} unread`)).toBeVisible()
    } else if (step === 'finish') {
      await act(async () => desk.finish())
      expect(screen.getByText('Result of Retry')).toBeVisible()
    } else {
      act(() => desk.change(step))
    }
  }
  if (desk.revision > initialRevision) {
    await desk.reply(true)
    expect(screen.getByText(`${desk.revision} unread`)).toBeVisible()
    expect(screen.getByRole('status')).not.toHaveTextContent(/I looked again/)
  }
  expect(desk.reads).toHaveLength(0)
  expect(desk.getBriefNarrative).toHaveBeenCalledTimes(trace.includes('succeed') ? 1 : 0)
}

for (const trace of traces('queued', 2)) {
  it(`Retry survives source changes: ${trace.join(' → ')}`, () => replay(trace))
}
