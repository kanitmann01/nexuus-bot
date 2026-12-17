import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkViewIpcResult } from '../../shared/ipc-contract'
import type { WorkView as WorkViewData } from '../../shared/work-view'
import { AuthGate } from './auth-gate'
import { ReadinessPill } from './readiness'
import { notifyReadinessChanged } from './readiness-refresh'
import { useWorkViewSnapshot } from './use-work-view-snapshot'
import { WorkView } from './work-view'

const view: WorkViewData = {
  generatedAt: 1_772_611_200_000,
  note: '1 unread message. No calendar is connected.',
  sources: [
    { id: 'workbook', status: 'quiet', count: 0, note: 'No workbook changes.' },
    { id: 'calendar', status: 'unavailable', count: 0, note: 'No calendar is connected.' },
    { id: 'mail', status: 'ready', count: 1, note: '1 unread message.' },
  ],
  items: [
    {
      key: 'mail:m1',
      source: 'mail',
      title: 'Renewal · 日本語',
      detail: 'body of the message 👍',
      at: 1_772_611_000_000,
      endsAt: null,
      allDay: false,
    },
  ],
}

function MountedWorkView(
  props: Pick<Parameters<typeof WorkView>[0], 'omitSources' | 'onOpenCalendar'>,
) {
  const { view, retry } = useWorkViewSnapshot()
  return <WorkView view={view} retry={retry} {...props} />
}

const getWorkView = vi.fn<() => Promise<WorkViewIpcResult>>()

beforeEach(() => {
  getWorkView.mockReset()
  Object.defineProperty(window, 'desk', { configurable: true, value: { getWorkView } })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('WorkView', () => {
  it('shows a status while the combined view loads', () => {
    getWorkView.mockReturnValue(new Promise(() => {}))
    render(<MountedWorkView />)
    expect(screen.getByRole('status')).toHaveTextContent('Gathering your work…')
  })

  it('renders the pooled items, every source state and unicode unchanged', async () => {
    getWorkView.mockResolvedValue({ ok: true, data: view })
    render(<MountedWorkView />)

    expect(await screen.findByText('In one view')).toBeInTheDocument()
    expect(screen.getByText(view.note)).toBeInTheDocument()
    expect(screen.getByText('Renewal · 日本語')).toBeInTheDocument()
    expect(screen.getByText('body of the message 👍')).toBeInTheDocument()
    const calendar = screen.getByText('Calendar').closest('li')
    expect(calendar).toHaveAttribute('data-source-status', 'unavailable')
    expect(screen.getByText('No calendar is connected.')).toBeInTheDocument()
    // Degradation is announced, not carried by colour alone.
    expect(screen.getByText('Unavailable:')).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Sources' })).toHaveAttribute('aria-live', 'polite')
  })

  it('offers a retry while a source is unavailable, and announces the refetched summary', async () => {
    getWorkView.mockResolvedValueOnce({ ok: true, data: view }).mockResolvedValueOnce({
      ok: true,
      data: {
        ...view,
        note: 'Nothing is waiting.',
        sources: view.sources.map((source) => ({
          ...source,
          status: 'quiet' as const,
          note:
            source.id === 'calendar' ? 'Nothing on calendar.ics in the next 7 days.' : source.note,
        })),
      },
    })
    render(<MountedWorkView />)

    await screen.findByText('In one view')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    const summary = await screen.findByRole('list', { name: 'Sources' })
    await waitFor(() => expect(summary).toHaveTextContent('Nothing on calendar.ics'))
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  })

  it('shows an all-day entry as All day, without repeating a midnight timestamp', async () => {
    const midnight = new Date(2026, 11, 9).getTime()
    getWorkView.mockResolvedValue({
      ok: true,
      data: {
        ...view,
        items: [
          {
            key: 'calendar:evt',
            source: 'calendar',
            title: 'Holiday',
            detail: 'Salle 2',
            at: midnight,
            endsAt: midnight + 86_400_000,
            allDay: true,
          },
        ],
      },
    })
    render(<MountedWorkView />)
    expect(await screen.findByText('Holiday')).toBeInTheDocument()
    expect(screen.getByText('All day')).toBeInTheDocument()
    expect(screen.queryByText(/12:00 AM/)).not.toBeInTheDocument()
  })

  it('lets the Desk omit a source the opening brief already lists, keeping its state', async () => {
    getWorkView.mockResolvedValue({
      ok: true,
      data: {
        ...view,
        items: [
          ...view.items,
          {
            key: 'workbook:changed:r1',
            source: 'workbook',
            title: 'Only in the brief',
            detail: 'Changed · $1.00 → $2.00',
            at: 1_772_611_100_000,
            endsAt: null,
            allDay: false,
          },
        ],
      },
    })
    render(<MountedWorkView omitSources={['workbook']} />)
    expect(await screen.findByText('Renewal · 日本語')).toBeInTheDocument()
    expect(screen.queryByText('Only in the brief')).not.toBeInTheDocument()
    expect(screen.getByText('No workbook changes.')).toBeInTheDocument()
  })

  it('says plainly when there is nothing waiting', async () => {
    getWorkView.mockResolvedValue({
      ok: true,
      data: {
        ...view,
        items: [],
        note: 'Nothing is asking for you right now.',
        sources: view.sources.map((source) => ({ ...source, status: 'quiet' as const, count: 0 })),
      },
    })
    render(<MountedWorkView />)
    expect(await screen.findByText(/Nothing is waiting/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  })

  it('surfaces a typed IPC error and retries on request', async () => {
    getWorkView
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
      })
      .mockResolvedValueOnce({ ok: true, data: view })
    render(<MountedWorkView />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-error-code', 'INVALID_PAYLOAD')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(getWorkView).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('In one view')).toBeInTheDocument()
  })

  it('turns a bridge rejection into an INTERNAL error, not a crash', async () => {
    getWorkView.mockRejectedValue(new Error('ipc unavailable'))
    render(<MountedWorkView />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-error-code', 'INTERNAL')
    expect(alert).not.toHaveTextContent('ipc unavailable')
  })
})

const withWorkbook = (available: boolean): WorkViewIpcResult => ({
  ok: true,
  data: {
    ...view,
    generatedAt: available ? 2 : 1,
    note: available ? 'The local sources are available.' : 'Workbook unavailable.',
    sources: view.sources.map((source) => ({
      ...source,
      status: source.id === 'workbook' && !available ? 'unavailable' : 'quiet',
      note:
        source.id === 'workbook'
          ? available
            ? 'No workbook changes.'
            : 'Workbook unavailable.'
          : source.note,
    })),
  },
})
const header = () => document.querySelector('[data-readiness]')
const combined = () => screen.getByRole('region', { name: 'Combined view' })
const workbook = () => combined().querySelector('[data-source="workbook"]')
const changed = () =>
  act(async () => {
    notifyReadinessChanged()
  })

function SharedViews({ showWork = true }: { showWork?: boolean } = {}) {
  const work = useWorkViewSnapshot()
  return (
    <>
      <ReadinessPill work={work.settled} />
      {showWork ? (
        <WorkView view={work.view} retry={work.retry} omitSources={['workbook', 'mail']} />
      ) : null}
    </>
  )
}

function pendingRead() {
  let resolve: (value: WorkViewIpcResult) => void = () => {}
  let reject: (reason: unknown) => void = () => {}
  const promise = new Promise<WorkViewIpcResult>((accept, refuse) => {
    resolve = accept
    reject = refuse
  })
  return { promise, resolve, reject }
}

function bridge(extra: Record<string, unknown> = {}) {
  const getAiReadiness = vi.fn(async () => ({ ok: true, data: { status: 'ready' } }))
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getWorkView, getAiReadiness, ...extra },
  })
  return getAiReadiness
}

async function expectWorkbook(available: boolean) {
  await screen.findByRole('heading', { name: 'In one view' })
  await waitFor(() => {
    expect(header()).toHaveAttribute('data-readiness', available ? 'ready' : 'partial')
    expect(workbook()).toHaveAttribute('data-source-status', available ? 'quiet' : 'unavailable')
  })
}

describe('header and combined view share the WorkView read', () => {
  it('settles both mounted views on the existing repair signal without a second read or a loading flash', async () => {
    const refresh = pendingRead()
    getWorkView.mockResolvedValueOnce(withWorkbook(false)).mockReturnValueOnce(refresh.promise)
    bridge()
    render(<SharedViews />)
    await expectWorkbook(false)
    expect(getWorkView).toHaveBeenCalledTimes(1)

    await changed()
    expect(getWorkView).toHaveBeenCalledTimes(2)
    expect(header()).toHaveAttribute('data-readiness', 'partial')
    expect(workbook()).toHaveAttribute('data-source-status', 'unavailable')
    expect(screen.queryByText('Gathering your work…')).not.toBeInTheDocument()

    await act(async () => {
      refresh.resolve(withWorkbook(true))
    })
    await expectWorkbook(true)
    expect(combined()).toHaveTextContent('No workbook changes.')
    expect(getWorkView).toHaveBeenCalledTimes(2)
  })

  it.each([
    { old: 'result', quietFirst: true },
    { old: 'rejection', quietFirst: true },
    { old: 'rejection', quietFirst: false },
  ])(
    'foreground Retry waits for the latest read: earlier $old, quiet first $quietFirst',
    async ({ old, quietFirst }) => {
      const earlier = pendingRead()
      const latest = pendingRead()
      getWorkView
        .mockResolvedValueOnce(withWorkbook(false))
        .mockReturnValueOnce(earlier.promise)
        .mockReturnValueOnce(latest.promise)
      const ai = bridge()
      render(<SharedViews />)
      await expectWorkbook(false)

      if (quietFirst) await changed()
      fireEvent.click(within(combined()).getByRole('button', { name: 'Try again' }))
      if (!quietFirst) {
        expect(ai).toHaveBeenCalledTimes(1)
        await changed()
      }
      await waitFor(() => expect(ai).toHaveBeenCalledTimes(2))
      expect(screen.getByText('Gathering your work…')).toBeInTheDocument()
      expect(header()).toHaveAttribute('data-readiness', 'partial')
      expect(ai).toHaveBeenCalledTimes(2)

      await act(async () => {
        latest.resolve(withWorkbook(true))
      })
      await expectWorkbook(true)
      await act(async () => {
        if (old === 'result') earlier.resolve(withWorkbook(false))
        else earlier.reject(new Error('Synthetic earlier failure'))
      })
      await expectWorkbook(true)
      expect(getWorkView).toHaveBeenCalledTimes(3)
      expect(ai).toHaveBeenCalledTimes(2)
    },
  )

  it('projects a genuinely latest refresh failure consistently instead of preserving false Ready', async () => {
    const refresh = pendingRead()
    getWorkView.mockResolvedValueOnce(withWorkbook(true)).mockReturnValueOnce(refresh.promise)
    bridge()
    render(<SharedViews />)
    await expectWorkbook(true)
    await changed()
    await expectWorkbook(true)

    await act(async () => {
      refresh.reject(new Error('Synthetic latest failure'))
    })
    expect(await within(combined()).findByRole('alert')).toHaveTextContent(
      'The main process did not respond.',
    )
    expect(header()).toHaveAttribute('data-readiness', 'partial')
    expect(header()).toHaveTextContent('The local sources could not be read.')
    expect(getWorkView).toHaveBeenCalledTimes(2)
  })

  it('returning to the combined view uses the same healed snapshot the header already read', async () => {
    getWorkView.mockResolvedValueOnce(withWorkbook(false)).mockResolvedValue(withWorkbook(true))
    bridge()
    const tree = render(<SharedViews />)
    await expectWorkbook(false)
    tree.rerender(<SharedViews showWork={false} />)
    await changed()
    await waitFor(() => expect(header()).toHaveAttribute('data-readiness', 'ready'))
    expect(screen.queryByRole('region', { name: 'Combined view' })).not.toBeInTheDocument()
    tree.rerender(<SharedViews />)
    await expectWorkbook(true)
    expect(getWorkView).toHaveBeenCalledTimes(2)
  })

  it('retiring the unlocked owner discards its pending read and opens a new snapshot after normal unlock', async () => {
    const previous = pendingRead()
    getWorkView.mockReturnValueOnce(previous.promise).mockResolvedValue(withWorkbook(true))
    bridge({
      getAuthState: vi.fn(async () => ({ ok: true, data: { state: 'unlocked' } })),
      logout: vi.fn(async () => ({ ok: true, data: { state: 'locked' } })),
      login: vi.fn(async () => ({ ok: true, data: { state: 'unlocked' } })),
    })
    render(
      <AuthGate>
        {(logout) => (
          <>
            <button type="button" onClick={() => void logout()}>
              Lock test workspace
            </button>
            <SharedViews />
          </>
        )}
      </AuthGate>,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Lock test workspace' }))
    await screen.findByRole('heading', { name: 'Unlock your desk' })
    await changed()
    expect(getWorkView).toHaveBeenCalledTimes(1)
    expect(header()).toBeNull()

    fireEvent.change(screen.getByLabelText('Passphrase'), {
      target: { value: 'synthetic fixture' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Unlock/i }))
    await expectWorkbook(true)
    await act(async () => {
      previous.resolve(withWorkbook(false))
    })
    await expectWorkbook(true)
    expect(getWorkView).toHaveBeenCalledTimes(2)
  })
})
