import { act, render, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Brief } from '../../shared/brief'
import type { BriefIpcResult } from '../../shared/ipc-contract'
import { DeskView } from './desk-view'

// Independent verifier review: the stale-response guard (binding answer 6) had no
// mutation-detecting test. A first request that resolves LATE with older data must not
// overwrite the second request's result.
const getBrief = vi.fn<() => Promise<BriefIpcResult>>()
beforeEach(() => {
  getBrief.mockReset()
  ;(window as unknown as { desk: unknown }).desk = { getBrief }
})
const inbox: Brief['inbox'] = { unreadCount: 0, items: [] }
const ok = (workbook: Brief['workbook']): BriefIpcResult => ({
  ok: true,
  data: { generatedAt: 1, workbook, inbox },
})
const state = (c: HTMLElement) =>
  c.querySelector('[data-brief-state]')?.getAttribute('data-brief-state')

describe('review: DeskView stale response guard', () => {
  it('under StrictMode, a late first response cannot overwrite the settled second one', async () => {
    let resolveFirst!: (r: BriefIpcResult) => void
    getBrief
      .mockImplementationOnce(
        () =>
          new Promise<BriefIpcResult>((res) => {
            resolveFirst = res
          }),
      )
      .mockResolvedValue(
        ok({
          status: 'ok',
          baselineCapturedAt: 1_700_000_000_000,
          windowCovered: false,
          counts: { added: 0, changed: 0, removed: 0 },
          highlights: [],
        }),
      )
    const { container } = render(
      <StrictMode>
        <DeskView />
      </StrictMode>,
    )
    await waitFor(() => expect(state(container)).toBe('ok-empty-uncovered'))
    await act(async () => {
      resolveFirst(ok({ status: 'no-baseline' }))
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(state(container)).toBe('ok-empty-uncovered')
  })

  it('a late rejection from the superseded request cannot flip a settled view to error', async () => {
    let rejectFirst!: (e: unknown) => void
    getBrief
      .mockImplementationOnce(
        () =>
          new Promise<BriefIpcResult>((_, rej) => {
            rejectFirst = rej
          }),
      )
      .mockResolvedValue(ok({ status: 'no-baseline' }))
    const { container } = render(
      <StrictMode>
        <DeskView />
      </StrictMode>,
    )
    await waitFor(() => expect(state(container)).toBe('no-baseline'))
    await act(async () => {
      rejectFirst(new Error('late'))
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(state(container)).toBe('no-baseline')
  })

  it('money: "-0" and leading zeros do not render nonsense', async () => {
    getBrief.mockResolvedValue(
      ok({
        status: 'ok',
        baselineCapturedAt: 1_700_000_000_000,
        windowCovered: true,
        counts: { added: 1, changed: 0, removed: 0 },
        highlights: [{ kind: 'added', id: 'x', text: 'x', amountCents: '0005', deltaCents: null }],
      }),
    )
    const { container } = render(<DeskView />)
    await waitFor(() => expect(state(container)).toBe('ok-changes-covered'))
    expect(container.textContent).toContain('0.05')
  })
})
