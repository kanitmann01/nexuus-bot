// Verifier review tests for #37 (spec-37): holes the locked degraded suite leaves open.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Brief } from '../../shared/brief'
import type { BriefIpcResult } from '../../shared/ipc-contract'
import { DeskView } from './desk-view'

const inbox: Brief['inbox'] = { unreadCount: 0, items: [] }
const direct = (workbook: Brief['workbook']): BriefIpcResult => ({
  ok: true,
  data: { generatedAt: 1, workbook, inbox },
})
const INVALID = direct({ status: 'invalid', expectedPath: '/d/w.csv' })
const FIRST = direct({ status: 'no-baseline' })
const getBrief = vi.fn<() => Promise<BriefIpcResult>>()
beforeEach(() => {
  getBrief.mockReset()
  Object.defineProperty(window, 'desk', { configurable: true, value: { getBrief } })
})
const defer = () => {
  let resolve!: (r: BriefIpcResult) => void
  const promise = new Promise<BriefIpcResult>((res) => {
    resolve = res
  })
  return { promise, resolve }
}
const region = () => screen.getByRole('region', { name: 'Opening brief' })
const stateIs = (s: string) =>
  waitFor(() => expect(region()).toHaveAttribute('data-brief-state', s))
const live = () => within(region()).getByRole('status')
const pinned = (el: HTMLElement) => {
  expect(el.tagName).toBe('P')
  expect(el).toHaveAttribute('aria-live', 'polite')
  expect(el).toHaveAttribute('aria-atomic', 'true')
  expect(within(region()).getAllByRole('status')).toEqual([el])
}

it('review: one status region keeps role/aria-live/aria-atomic across loading, error, retry, success', async () => {
  getBrief.mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(INVALID)
  const pending = defer()
  getBrief.mockReturnValueOnce(pending.promise)
  render(<DeskView />)
  const node = live()
  pinned(node)
  await stateIs('error')
  pinned(node)
  expect(live()).toBe(node)
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await stateIs('loading')
  expect(live()).toBe(node)
  pinned(node)
  await act(async () => pending.resolve(FIRST))
  expect(live()).toBe(node)
  pinned(node)
})

it('review: status region is the same node under StrictMode double-mount', async () => {
  getBrief.mockResolvedValue(FIRST)
  render(
    <StrictMode>
      <DeskView />
    </StrictMode>,
  )
  const node = live()
  await stateIs('no-baseline')
  expect(live()).toBe(node)
  pinned(node)
})

it.each([
  ['rejection', () => Promise.reject(new Error('file too large: sk-secret /Users/secret'))],
  [
    'envelope',
    () =>
      Promise.resolve({
        ok: false as const,
        error: { code: 'file_too_large', message: 'CSV too large (21 MiB) sk-secret' },
      }),
  ],
])('review: %s carrying a secret and "too large" never reaches the DOM', async (_n, fail) => {
  getBrief.mockImplementation(fail as () => Promise<BriefIpcResult>)
  const { container } = render(<DeskView />)
  await stateIs('error')
  const html = container.innerHTML
  expect(container.textContent).not.toMatch(/secret|too large|MiB|file_too_large|INTERNAL/i)
  expect(html).not.toMatch(/sk-secret|too large|MiB/i)
  expect(container.textContent).toContain('The opening brief could not be loaded.')
})

it('review: double-activating Retry in one tick fires exactly one new request', async () => {
  getBrief.mockResolvedValueOnce(INVALID)
  const pending = defer()
  getBrief.mockReturnValueOnce(pending.promise)
  render(<DeskView />)
  await stateIs('invalid')
  const button = screen.getByRole('button', { name: 'Retry' })
  fireEvent.click(button)
  fireEvent.click(button)
  expect(getBrief).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  await act(async () => pending.resolve(FIRST))
})

it('review: ok-empty-uncovered announces the baseline timestamp, changes-uncovered the changes', async () => {
  const ok = (windowCovered: boolean, added: number): Brief['workbook'] => ({
    status: 'ok',
    baselineCapturedAt: Date.UTC(2026, 0, 2, 12, 0),
    windowCovered,
    counts: { added, changed: 0, removed: 0 },
    highlights: [],
  })
  const stamp = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(Date.UTC(2026, 0, 2, 12, 0))
  getBrief.mockResolvedValueOnce(direct(ok(false, 0))).mockResolvedValueOnce(direct(ok(false, 2)))
  const { unmount } = render(<DeskView />)
  await stateIs('ok-empty-uncovered')
  expect(live()).toHaveTextContent(`Nothing changed since ${stamp}.`)
  expect(region().textContent).toContain(`Nothing changed since ${stamp}`)
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  unmount()
  render(<DeskView />)
  await stateIs('ok-changes-uncovered')
  expect(live()).toHaveTextContent('Opening brief loaded with workbook changes.')
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
})
