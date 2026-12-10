// Issue #37 (spec-37-interfaces.md): visible failure, degraded sections and Retry for the opening
// brief. Table-driven, one harness; each row names the regression it pins. No model call exists.
// Main-side mapping rows (stat/read race, over-size -> invalid): src/main/workbook/degraded-read.test.ts.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Brief } from '../../shared/brief'
import type { BriefIpcResult } from '../../shared/ipc-contract'
import { DeskView } from './desk-view'

const P = '/data/workbook.csv'
const ERROR_COPY = 'The opening brief could not be loaded. Please try again.'
const LOADING = 'Loading opening brief…'
const LEAKS = /sk-secret|\/Users\/secret|MODEL_TIMEOUT|INTERNAL|\bIPC\b/
const CAUSE = /too (large|big)|20\s?MiB|\bMB\b/i
const squash = (text: string | null) => (text ?? '').replace(/\s+/g, ' ').trim()

const inbox: Brief['inbox'] = {
  unreadCount: 2,
  items: [
    { id: 'i1', title: 'Quarterly invoice overdue', source: 'billing', receivedAt: 2 },
    { id: 'i2', title: 'Lunch with Priya', source: 'calendar', receivedAt: 1 },
  ],
}
const direct = (workbook: Brief['workbook']): BriefIpcResult => ({
  ok: true,
  data: { generatedAt: 1, workbook, inbox },
})
const empty = { added: 0, changed: 0, removed: 0 }
const okWith = (counts = empty): Brief['workbook'] => ({
  status: 'ok',
  baselineCapturedAt: 1,
  windowCovered: true,
  counts,
  highlights: [],
})
const MISSING = direct({ status: 'missing', reason: 'file_missing', expectedPath: P })
const INVALID = direct({ status: 'invalid', expectedPath: P })
const FIRST = direct({ status: 'no-baseline' })
const reject = () => Promise.reject(new Error('sk-secret /Users/secret'))
const envelope = (): Promise<BriefIpcResult> =>
  Promise.resolve({ ok: false, error: { code: 'MODEL_TIMEOUT', message: 'sk-secret timed out' } })
const resolves = (result: BriefIpcResult) => () => Promise.resolve(result)

const getBrief = vi.fn<() => Promise<BriefIpcResult>>()
beforeEach(() => {
  getBrief.mockReset()
  Object.defineProperty(window, 'desk', { configurable: true, value: { getBrief } })
})
const defer = () => {
  let settle!: [(r: BriefIpcResult) => void, (e: unknown) => void]
  const promise = new Promise<BriefIpcResult>((res, rej) => {
    settle = [res, rej]
  })
  return { promise, resolve: settle[0], reject: settle[1] }
}
const region = () => screen.getByRole('region', { name: /Opening brief|Brief is loading/ })
const stateIs = (state: string) =>
  waitFor(() => expect(region()).toHaveAttribute('data-brief-state', state))
const status = () => squash(within(region()).queryByRole('status')?.textContent ?? '<no status>')
const retry = () => fireEvent.click(within(region()).getByRole('button', { name: 'Retry' }))
const retries = () => screen.queryAllByRole('button', { name: 'Retry' }).length
const noUnread = () => expect(region().textContent).not.toContain('unread')

// [regression pinned, response, state, error code, Retry offered, polite announcement, visible copy]
// biome-ignore format: one row per case
it.each([
  ['rejected call: exception leak or no Retry', reject, 'error', 'INTERNAL', true, '', ERROR_COPY],
  ['error envelope (model code): message/code leak or no Retry', envelope, 'error', 'MODEL_TIMEOUT', true, '', ERROR_COPY],
  ['file_missing: first setup mistaken for an alert', resolves(MISSING), 'first-look-missing', null, true, 'Workbook not found. Add it and try again.',
    'First look: workbook not found yet.'],
  ['no_data_source: wrong source claim or no Retry', resolves(direct({ status: 'missing', reason: 'no_data_source', expectedPath: P })), 'first-look-missing', null, true, 'No data folder is available. Check it and try again.',
    "First look: I can't reach your data folder, so I have no workbook to read."],
  ['invalid (also file_too_large via the #123 mapping): lost inbox, no guidance, or cause claimed', resolves(INVALID), 'invalid', null, true, 'The workbook could not be read. Check it and try again.',
    'The workbook could not be read. Check the file size and format, then try again.'],
  ['no-baseline: first snapshot misreported as failure', resolves(FIRST), 'no-baseline', null, false, 'First look: workbook snapshot recorded.', null],
  ['ok zero changes: empty misreported as failure or retryable', resolves(direct(okWith())), 'ok-empty-covered', null, false, 'Nothing changed in the last 24 hours.', null],
  ['ok with changes: success not announced', resolves(direct(okWith({ ...empty, added: 1 }))), 'ok-changes-covered', null, false, 'Opening brief loaded with workbook changes.', null],
] as [string, () => Promise<BriefIpcResult>, string, string | null, boolean, string, string | null][])(
  '%s', async (_regression, given, state, code, hasRetry, announced, copy) => {
    getBrief.mockImplementation(given)
    const { container } = render(<DeskView />)
    expect(status()).toBe(LOADING)
    await waitFor(() => expect(region()).not.toHaveAttribute('data-brief-state', 'loading'))
    const text = squash(region().textContent)

    expect(region()).toHaveAttribute('data-brief-state', state)
    if (code) expect(region()).toHaveAttribute('data-error-code', code)
    expect(status()).toBe(announced)
    expect(retries()).toBe(hasRetry ? 1 : 0)
    const alerts = within(region()).queryAllByRole('alert')
    expect(alerts.map((a) => squash(a.textContent))).toEqual(state === 'error' ? [ERROR_COPY] : [])
    if (copy) expect(text).toContain(copy)
    expect(text.includes('2 unread') && text.includes('Quarterly invoice overdue')).toBe(state !== 'error')
    expect(container.textContent).not.toMatch(LEAKS)
    expect(text).not.toMatch(CAUSE)
  },
)

// pins: no fresh call, stale UI while pending, missing announcement, or Retry lost when still degraded
// biome-ignore format: one row per case
it.each([
  ['rejected call', reject, 'error', FIRST, 'no-baseline'],
  ['error envelope', envelope, 'error', FIRST, 'no-baseline'],
  ['missing file', resolves(MISSING), 'first-look-missing', FIRST, 'no-baseline'],
  ['invalid, still invalid', resolves(INVALID), 'invalid', INVALID, 'invalid'],
] as const)('retry succeeds from %s', async (_name, first, from, next, to) => {
  getBrief.mockImplementationOnce(first)
  const pending = defer()
  getBrief.mockReturnValueOnce(pending.promise)
  render(<DeskView />)
  await stateIs(from)
  const live = within(region()).getByRole('status')

  retry()

  expect(getBrief).toHaveBeenCalledTimes(2)
  expect(region()).toHaveAttribute('data-brief-state', 'loading')
  expect(status()).toBe(LOADING)
  expect(retries()).toBe(0)
  expect(screen.queryByRole('alert')).toBeNull()
  noUnread()
  await act(async () => pending.resolve(next))
  expect(region()).toHaveAttribute('data-brief-state', to)
  expect(within(region()).getByRole('status')).toBe(live)
  expect([LOADING, '']).not.toContain(status())
  expect(retries()).toBe(to === 'invalid' ? 1 : 0)
  expect(getBrief).toHaveBeenCalledTimes(2)
})

// pins: Retry disappears, stale inbox shown, or an automatic extra request
it.each([
  ['rejects', reject],
  ['returns an error envelope', envelope],
])('retry that %s shows the whole-call error again with a usable Retry', async (_n, again) => {
  getBrief.mockResolvedValueOnce(INVALID).mockImplementationOnce(again)
  render(<DeskView />)
  await stateIs('invalid')

  retry()
  await stateIs('error')
  await new Promise((resolve) => setTimeout(resolve, 20))

  expect(getBrief).toHaveBeenCalledTimes(2)
  expect(screen.getAllByRole('alert').map((a) => squash(a.textContent))).toEqual([ERROR_COPY])
  expect(status()).toBe('')
  noUnread()
  getBrief.mockResolvedValueOnce(FIRST)
  retry()
  await stateIs('no-baseline')
  expect(getBrief).toHaveBeenCalledTimes(3)
})

// pins: a superseded StrictMode request overwriting the retry result or its announcement
it.each([
  ['resolves', (d: ReturnType<typeof defer>) => d.resolve(direct(okWith({ ...empty, added: 9 })))],
  ['rejects', (d: ReturnType<typeof defer>) => d.reject(new Error('late'))],
])('a stale initial request that %s after Retry cannot overwrite the retry', async (_n, late) => {
  const stale = defer()
  getBrief.mockImplementationOnce(() => stale.promise).mockImplementationOnce(reject)
  getBrief.mockResolvedValueOnce(FIRST)
  render(
    <StrictMode>
      <DeskView />
    </StrictMode>,
  )
  await stateIs('error')
  retry()
  await stateIs('no-baseline')

  await act(async () => late(stale))

  expect(region()).toHaveAttribute('data-brief-state', 'no-baseline')
  expect(status()).toBe('First look: workbook snapshot recorded.')
})

it('a rejection arriving after unmount is ignored without console noise', async () => {
  // pins: setState after unmount on the failure path
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const pending = defer()
  getBrief.mockReturnValue(pending.promise)
  render(<DeskView />).unmount()
  await act(async () => pending.reject(new Error('late')))
  expect(errors).not.toHaveBeenCalled()
})

it('says when a retry in a degraded state was checked, so Retry is not a silent no-op', async () => {
  getBrief.mockResolvedValue(MISSING)
  render(<DeskView />)
  await stateIs('first-look-missing')
  expect(region().textContent).not.toContain('I looked again')

  retry()
  await stateIs('first-look-missing')

  expect(getBrief).toHaveBeenCalledTimes(2)
  expect(region().textContent).toContain('I looked again at')
})
