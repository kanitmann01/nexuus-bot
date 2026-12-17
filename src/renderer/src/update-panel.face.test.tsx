// Face lighting in the update panel (slice C of #106, spec C2/C3). UpdatePanel tracks its own `busy`
// around the update check, the download and the other actions, so it is one of the three places a
// wait lives; the hook is not involved.
//
// Contract: while `busy` the face is lit (mood `working`) once the action outlasts 100 ms, with the
// label `Downloading the update` when the state is `downloading`, `Checking for updates` when it is
// `checking`, and `Working` otherwise (channel change, install). A success after lighting flashes
// `done` then returns to idle; an action that ends in an error (envelope error or thrown bridge
// failure) ends QUIETLY: no `done`, no `blocked`, idle, nothing left in the store or on the timer
// queue (D34/D43). Unmounting mid-wait withdraws the claim without a done.
//
// All of this is RED until C2 lands. The existing update-panel tests are untouched.
// Time is vitest fake timers; the bridge is a set of deferred promises, as in update-panel.test.tsx.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import FaceSlot from './face/FaceSlot'
import { DONE_DURATION_MS } from './face/moods'
import { getSnapshot, listFaceActivities, resetFaceStore } from './face/store'
import { UpdatePanel } from './update-panel'

interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}

const defer = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const CHECKING = 'Checking for updates'
const DOWNLOADING = 'Downloading the update'
const WORKING = 'Working'

type Envelope =
  | { ok: true; data: unknown }
  | { ok: false; error: { code: string; message: string } }
const ok = (data: unknown): Envelope => ({ ok: true, data })
const failure = (code: string, message: string): Envelope => ({
  ok: false,
  error: { code, message },
})

const mood = () => getSnapshot().mood
const label = () => getSnapshot().label
const advance = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}
const flush = async () => {
  await act(async () => {})
}
const settle = async (action: () => void) => {
  await act(async () => {
    action()
  })
}
const moodsAcross = (steps: readonly number[]): string[] => {
  const seen: string[] = []
  for (const ms of steps) {
    advance(ms)
    seen.push(mood())
  }
  return seen
}
const WINDOW = [0, 1, 10, 50, 500, DONE_DURATION_MS - 561, 100, DONE_DURATION_MS]

/**
 * Mounts the panel with a deferred promise behind each action; the first read settles at once.
 * The real face is mounted only when asked: its brain keeps its own timers, which would blur the
 * `vi.getTimerCount()` assertions that prove the wait left nothing behind.
 */
const setup = async (
  state: object = { status: 'idle', version: null },
  { withFace = false, platform = 'win32' }: { withFace?: boolean; platform?: string } = {},
) => {
  const check = defer<Envelope>()
  const download = defer<Envelope>()
  const install = defer<Envelope>()
  const channel = defer<Envelope>()
  const desk = {
    getVersion: vi.fn(() => Promise.resolve(ok({ version: '1.2.3', platform }))),
    getUpdateChannel: vi.fn(() => Promise.resolve(ok({ channel: 'alpha' }))),
    getUpdateState: vi.fn(() => Promise.resolve(ok(state))),
    getUpdateFeed: vi.fn(() =>
      Promise.resolve(
        ok({
          configured: true,
          host: 'updates.example.com',
          installSupported: platform !== 'darwin',
        }),
      ),
    ),
    checkForUpdate: vi.fn(() => check.promise),
    downloadUpdate: vi.fn(() => download.promise),
    installUpdate: vi.fn(() => install.promise),
    setUpdateChannel: vi.fn(() => channel.promise),
  }
  Object.defineProperty(window, 'desk', { configurable: true, value: desk })
  const onDismiss = vi.fn()
  const view = render(
    <>
      {withFace ? <FaceSlot slot="rail" /> : null}
      <UpdatePanel dismissedUpdateVersion={null} onDismiss={onDismiss} />
    </>,
  )
  await flush()
  return { desk, check, download, install, channel, onDismiss, ...view }
}

const clickCheck = () => fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
const clickDownload = () => fireEvent.click(screen.getByRole('button', { name: 'Download' }))

let errors: MockInstance<typeof console.error>

beforeEach(() => {
  vi.useFakeTimers()
  errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  resetFaceStore()
})

afterEach(() => {
  const complaints = errors.mock.calls.map((call) => String(call[0]))
  errors.mockRestore()
  resetFaceStore()
  vi.useRealTimers()
  expect(complaints).toEqual([])
})

describe('UpdatePanel: the update check', () => {
  it('lights working with "Checking for updates" once the check outlasts 100 ms, not before', async () => {
    const { check, container } = await setup(undefined, { withFace: true })
    expect(mood()).toBe('idle')
    clickCheck()
    expect(screen.getByText('Checking...')).toBeInTheDocument()
    expect(mood()).toBe('idle')

    advance(99)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toHaveLength(0)

    advance(1)
    expect(mood()).toBe('working')
    expect(label()).toBe(CHECKING)
    const face = container.querySelector('[data-face-slot="rail"] .face-box')
    expect(face).toHaveAttribute('data-mood', 'working')
    expect(face).toHaveAttribute('title', `Nexuus Bot: ${CHECKING}`)

    await settle(() => check.resolve(ok({ status: 'not-available', version: null })))
  })

  it('never lights for a check that finishes inside the gate, and never flashes done', async () => {
    const { check } = await setup()
    clickCheck()
    advance(60)
    await settle(() => check.resolve(ok({ status: 'not-available', version: null })))
    expect(screen.getByText('You are up to date.')).toBeInTheDocument()
    expect(moodsAcross([0, 1, 39, DONE_DURATION_MS]).filter((m) => m !== 'idle')).toEqual([])
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('flashes done after a lit successful check, then returns to idle', async () => {
    const { check } = await setup()
    clickCheck()
    advance(150)
    expect(mood()).toBe('working')

    await settle(() => check.resolve(ok({ status: 'not-available', version: null })))
    expect(screen.getByText('You are up to date.')).toBeInTheDocument()
    advance(0)
    expect(mood()).toBe('done')
    advance(DONE_DURATION_MS - 50)
    expect(mood()).toBe('done')
    advance(60)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a check that ends in an envelope error ends quietly: no done, no blocked, idle, nothing left', async () => {
    const { check } = await setup()
    clickCheck()
    advance(150)
    expect(mood()).toBe('working')
    expect(label()).toBe(CHECKING)

    await settle(() => check.resolve(failure('UPDATE_CHECK_FAILED', 'The update check failed.')))
    expect(screen.getByRole('alert')).toHaveAttribute('data-error-code', 'UPDATE_CHECK_FAILED')
    expect(mood()).not.toBe('blocked')
    expect(moodsAcross(WINDOW).filter((m) => m !== 'idle')).toEqual([])
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a check that throws a bridge failure ends quietly too', async () => {
    const { check } = await setup()
    clickCheck()
    advance(150)
    expect(mood()).toBe('working')

    await settle(() => check.reject(new Error('bridge down')))
    expect(screen.getByRole('alert')).toHaveAttribute('data-error-code', 'INTERNAL')
    expect(moodsAcross(WINDOW).filter((m) => m !== 'idle')).toEqual([])
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a second check after a failed one lights again with the same label', async () => {
    const { desk, check } = await setup()
    clickCheck()
    advance(150)
    await settle(() => check.reject(new Error('down')))
    advance(DONE_DURATION_MS + 100)
    expect(mood()).toBe('idle')

    const second = defer<Envelope>()
    desk.checkForUpdate.mockReturnValueOnce(second.promise)
    clickCheck()
    advance(99)
    expect(mood()).toBe('idle')
    advance(1)
    expect(mood()).toBe('working')
    expect(label()).toBe(CHECKING)
    await settle(() => second.resolve(ok({ status: 'not-available', version: null })))
    advance(0)
    expect(mood()).toBe('done')
    advance(DONE_DURATION_MS + 10)
    expect(mood()).toBe('idle')
  })
})

describe('UpdatePanel: the download', () => {
  const AVAILABLE = { status: 'available', version: '2' }

  it('lights working with "Downloading the update" once the download outlasts 100 ms', async () => {
    const { download } = await setup(AVAILABLE)
    clickDownload()
    expect(screen.getByText('Downloading...')).toBeInTheDocument()
    advance(99)
    expect(mood()).toBe('idle')
    advance(1)
    expect(mood()).toBe('working')
    expect(label()).toBe(DOWNLOADING)

    await settle(() => download.resolve(ok({ status: 'downloaded', version: '2' })))
  })

  it('flashes done after a lit successful download, then idle', async () => {
    const { download } = await setup(AVAILABLE)
    clickDownload()
    advance(150)
    expect(mood()).toBe('working')

    await settle(() => download.resolve(ok({ status: 'downloaded', version: '2' })))
    expect(screen.getByText('Update 2 downloaded.')).toBeInTheDocument()
    advance(0)
    expect(mood()).toBe('done')
    advance(DONE_DURATION_MS + 10)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a download that ends in an envelope error ends quietly and restores the offer', async () => {
    const { download } = await setup(AVAILABLE)
    clickDownload()
    advance(150)
    expect(mood()).toBe('working')
    expect(label()).toBe(DOWNLOADING)

    await settle(() => download.resolve(failure('UPDATE_DOWNLOAD_FAILED', 'The download failed.')))
    expect(screen.getByRole('alert')).toHaveAttribute('data-error-code', 'UPDATE_DOWNLOAD_FAILED')
    expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled()
    expect(mood()).not.toBe('blocked')
    expect(moodsAcross(WINDOW).filter((m) => m !== 'idle')).toEqual([])
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a download that throws a bridge failure ends quietly too', async () => {
    const { download } = await setup(AVAILABLE)
    clickDownload()
    advance(150)
    expect(mood()).toBe('working')

    await settle(() => download.reject(new Error('bridge down')))
    expect(screen.getByRole('alert')).toHaveAttribute('data-error-code', 'INTERNAL')
    expect(moodsAcross(WINDOW).filter((m) => m !== 'idle')).toEqual([])
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('UpdatePanel: the other actions use the default label', () => {
  it('a channel change that outlasts the gate lights as "Working"', async () => {
    const { channel } = await setup()
    fireEvent.change(screen.getByRole('combobox', { name: 'Update channel' }), {
      target: { value: 'stable' },
    })
    advance(99)
    expect(mood()).toBe('idle')
    advance(1)
    expect(mood()).toBe('working')
    expect(label()).toBe(WORKING)

    await settle(() => channel.resolve(ok({ channel: 'stable' })))
    advance(0)
    expect(mood()).toBe('done')
    advance(DONE_DURATION_MS + 10)
    expect(mood()).toBe('idle')
  })

  it('an install that outlasts the gate lights as "Working", and a failed install ends quietly', async () => {
    const { install } = await setup({ status: 'downloaded', version: '2' })
    fireEvent.click(screen.getByRole('button', { name: 'Install and restart' }))
    advance(150)
    expect(mood()).toBe('working')
    expect(label()).toBe(WORKING)

    await settle(() => install.resolve(failure('UPDATE_INSTALL_FAILED', 'The install failed.')))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(moodsAcross(WINDOW).filter((m) => m !== 'idle')).toEqual([])
    expect(listFaceActivities()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('UpdatePanel: leaving mid-wait', () => {
  it('unmounting while a check is lit withdraws the claim with no done and no timers', async () => {
    const { check, unmount } = await setup()
    clickCheck()
    advance(150)
    expect(mood()).toBe('working')

    unmount()
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    expect(moodsAcross([0, 1, 50, DONE_DURATION_MS]).filter((m) => m !== 'idle')).toEqual([])

    await settle(() => check.resolve(ok({ status: 'not-available', version: null })))
    advance(DONE_DURATION_MS)
    expect(mood()).toBe('idle')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a Settings remount after an abandoned download leaks no claim and starts idle', async () => {
    const first = await setup({ status: 'available', version: '2' })
    clickDownload()
    advance(150)
    expect(mood()).toBe('working')
    first.unmount()
    expect(listFaceActivities()).toEqual([])

    // The user comes back to Settings: a fresh panel that is not busy lights nothing.
    const second = await setup({ status: 'idle', version: null })
    advance(DONE_DURATION_MS)
    expect(mood()).toBe('idle')
    expect(listFaceActivities()).toEqual([])
    second.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('unmounting inside the gate leaves no timer', async () => {
    const { unmount } = await setup()
    clickCheck()
    advance(40)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
    advance(1000)
    expect(mood()).toBe('idle')
  })
})
