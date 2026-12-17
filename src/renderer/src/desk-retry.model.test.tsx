import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Brief } from '../../shared/brief'
import { DESK_HEALTH_RETRY_MS, type DeskHealth } from '../../shared/desk-health'
import type { BriefIpcResult, BriefNarrativeIpcResult } from '../../shared/ipc-contract'
import { DeskView } from './desk-view'
import { notifyInboxChanged } from './inbox-refresh'
import { notifyReadinessChanged, subscribeReadinessChanged } from './readiness-refresh'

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

const faults = ['internal envelope', 'bridge rejection'] as const
type QuietFault = (typeof faults)[number]

const faultSchedules: QuietFault[][] = [
  [],
  ...faults.map((fault) => [fault]),
  ...faults.flatMap((first) => faults.map((second) => [first, second])),
]

const prior: Brief['workbook'] = {
  status: 'missing',
  reason: 'file_missing',
  hadBaseline: true,
  expectedPath: 'synthetic/workbook.csv',
}
const recovered: Brief['workbook'] = { status: 'no-baseline' }
const replyBrief = (workbook: Brief['workbook'], title: string): BriefIpcResult => ({
  ok: true,
  data: {
    generatedAt: 1_772_611_200_000,
    workbook,
    inbox: {
      unreadCount: 1,
      items: [{ id: 'fixture', title, source: 'fixture', receivedAt: 1_772_611_200_000 }],
    },
  },
})

const tick = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(DESK_HEALTH_RETRY_MS)
  })

async function mountRecovery() {
  type Reply = BriefIpcResult | QuietFault
  const pending: Array<(value: Reply) => void> = []
  let first = true
  const getBrief = vi.fn(async (): Promise<BriefIpcResult> => {
    if (first) {
      first = false
      return replyBrief(prior, 'Previously visible work')
    }
    return new Promise((resolve, reject) => {
      pending.push((value) => {
        if (value === 'bridge rejection') reject(new Error('Synthetic transport delay'))
        else if (value === 'internal envelope')
          resolve({
            ok: false,
            error: { code: 'INTERNAL', message: 'Synthetic local read failure' },
          })
        else resolve(value)
      })
    })
  })
  const checkDataSource = vi.fn(async () => ({ ok: true, data: { status: 'found' } }))
  const getBriefNarrative = vi.fn()
  const health = vi.fn<(next: DeskHealth) => void>()
  const sourceChanged = new Set<() => void>()
  vi.stubGlobal('desk', {
    getBrief,
    checkDataSource,
    getDataSource: async () => ({ ok: true, data: { path: 'synthetic', isDefault: false } }),
    listInbox: async () => ({ ok: true, data: [] }),
    onSourcesChanged: (notify: () => void) => {
      sourceChanged.add(notify)
      return () => sourceChanged.delete(notify)
    },
  })
  const mounted = render(<DeskView onHealthChange={health} />)
  await act(async () => {})
  window.desk.getBriefNarrative = getBriefNarrative
  return {
    health,
    checkDataSource,
    getBrief,
    getBriefNarrative,
    unmount: mounted.unmount,
    notifySources: () => {
      for (const notify of sourceChanged) notify()
    },
    async reply(value: Reply, i = 0) {
      const [respond] = pending.splice(i, 1)
      if (!respond) throw new Error('Expected a pending Desk read')
      await act(async () => respond(value))
    },
  }
}

const region = () => screen.getByRole('region', { name: 'Opening brief' })

describe('quiet recovery model', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  for (const schedule of faultSchedules) {
    it(`recovers after faults: ${schedule.join(' → ') || 'none'}`, async () => {
      vi.useFakeTimers()
      const desk = await mountRecovery()
      for (const fault of schedule) {
        await tick()
        await desk.reply(fault)
        expect(region()).toHaveAttribute('data-brief-state', 'missing-baseline')
        expect(region()).toHaveTextContent('Previously visible work')
        expect(desk.health).toHaveBeenLastCalledWith({ status: 'blocked', reason: 'workbook' })
      }

      await tick()
      await desk.reply(replyBrief(recovered, 'Newly read work'))
      expect(region()).toHaveAttribute('data-brief-state', 'no-baseline')
      expect(region()).toHaveTextContent('Newly read work')
      expect(desk.health).toHaveBeenLastCalledWith({ status: 'healthy' })
      await tick()
      expect(desk.getBrief).toHaveBeenCalledTimes(schedule.length + 2)
      expect(desk.checkDataSource).toHaveBeenCalledTimes(schedule.length + 1)
      expect(desk.getBriefNarrative).not.toHaveBeenCalled()
    })
  }

  it('does not relaunch or announce a reconciliation while its brief is outstanding', async () => {
    vi.useFakeTimers()
    const desk = await mountRecovery()
    const changed = vi.fn()
    const stop = subscribeReadinessChanged(changed)
    try {
      await tick()
      await tick()
      await tick()
      expect(desk.getBrief).toHaveBeenCalledTimes(2)
      expect(desk.checkDataSource).toHaveBeenCalledTimes(1)
      expect(desk.health).toHaveBeenLastCalledWith({ status: 'blocked', reason: 'workbook' })
      expect(changed).not.toHaveBeenCalled()
      await desk.reply(replyBrief(recovered, 'Newly read work'))
      expect(desk.health).toHaveBeenLastCalledWith({ status: 'healthy' })
      expect(changed).toHaveBeenCalledTimes(1)
      expect(desk.getBriefNarrative).not.toHaveBeenCalled()
    } finally {
      stop()
    }
  })

  it.each([
    prior,
    { status: 'invalid', expectedPath: prior.expectedPath },
    { status: 'paused' },
  ] satisfies Brief['workbook'][])(
    'accepts the actual brief rather than the probe on $status',
    async (workbook) => {
      vi.useFakeTimers()
      const desk = await mountRecovery()
      await tick()
      await desk.reply(replyBrief(workbook, 'Latest read from the source'))
      expect(region()).toHaveTextContent('Latest read from the source')
      expect(region()).toHaveAttribute(
        'data-brief-state',
        workbook.status === 'missing' ? 'missing-baseline' : workbook.status,
      )
      expect(desk.getBriefNarrative).not.toHaveBeenCalled()
    },
  )

  it('does not treat a named Inbox failure as a transient transport fault', async () => {
    vi.useFakeTimers()
    const desk = await mountRecovery()
    await tick()
    await desk.reply({
      ok: false,
      error: { code: 'INBOX_UNAVAILABLE', message: 'Synthetic inbox error' },
    })
    expect(screen.getByRole('alert')).toHaveTextContent(/could not be loaded/)
    expect(desk.health).toHaveBeenLastCalledWith({ status: 'blocked', reason: 'inbox' })
    expect(desk.getBriefNarrative).not.toHaveBeenCalled()
  })

  it.each(['readiness', 'source watcher'] as const)(
    'a change from %s retires an outstanding reconciliation',
    async (signal) => {
      vi.useFakeTimers()
      const desk = await mountRecovery()
      await tick()
      await act(async () => {
        if (signal === 'readiness') notifyReadinessChanged()
        else desk.notifySources()
      })
      expect(desk.getBrief).toHaveBeenCalledTimes(3)
      await desk.reply(replyBrief(recovered, 'Work from the new source'), 1)
      await desk.reply(replyBrief(recovered, 'Expired workbook data'))
      expect(region()).toHaveTextContent('Work from the new source')
      expect(region()).not.toHaveTextContent('Expired workbook data')
      expect(desk.getBriefNarrative).not.toHaveBeenCalled()
    },
  )

  it('foreground Retry wins over a held reconciliation', async () => {
    vi.useFakeTimers()
    const desk = await mountRecovery()
    await tick()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await desk.reply('bridge rejection')
    expect(screen.getByRole('region', { name: 'Brief is loading' })).toBeInTheDocument()
    await desk.reply('internal envelope')
    expect(screen.getByRole('alert')).toHaveTextContent(/could not be loaded/)
    expect(desk.getBriefNarrative).not.toHaveBeenCalled()
  })

  it('disposing the owner prevents a late reconciliation or more probe reads', async () => {
    vi.useFakeTimers()
    const desk = await mountRecovery()
    await tick()
    const changed = vi.fn()
    const stop = subscribeReadinessChanged(changed)
    try {
      desk.unmount()
      await desk.reply(replyBrief(recovered, 'Old workspace'))
      await tick()
      expect(screen.queryByRole('region', { name: 'Opening brief' })).not.toBeInTheDocument()
      expect(desk.checkDataSource).toHaveBeenCalledTimes(1)
      expect(changed).not.toHaveBeenCalled()
      expect(desk.getBriefNarrative).not.toHaveBeenCalled()
    } finally {
      stop()
    }
  })
})
