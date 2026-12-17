import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type {
  FollowThroughRequest,
  FollowThroughResult,
  FollowThroughView,
} from '../../../shared/follow-through'
import { FollowThroughViewScreen } from './follow-through-view'

describe('Follow-through screen (mocked local IPC)', () => {
  it('dispatches only ordinary explicit choices in the active mode and retains scope', async () => {
    const now = Date.now()
    const revision = '7af00000-0000-4000-8000-000000000001'
    const projectId = '7af00000-0000-4000-8000-000000000003'
    const otherProjectId = '7af00000-0000-4000-8000-000000000005'
    const itemId = '7af00000-0000-4000-8000-000000000004'
    const occurrence = {
      id: 'f'.repeat(64),
      title: 'Venue review',
      sourceLabel: 'fictional.ics',
      startsAt: now + 3_600_000,
      sample: true,
    }
    const review = { status: 'current' as const, occurrence }
    let snapshot: FollowThroughView = {
      mode: 'sample',
      revision,
      checkedAt: now,
      learningEnabled: true,
      calendar: 'ready',
      choices: [occurrence],
      projects: [
        {
          id: projectId,
          name: 'Community event',
          review,
          learning: { status: 'observing', items: 0, reviews: 0 },
        },
        {
          id: otherProjectId,
          name: 'Support handoff',
          review: { status: 'unlinked' },
          learning: { status: 'observing', items: 0, reviews: 0 },
        },
      ],
      items: [
        {
          id: itemId,
          projectId,
          kind: 'external-confirmation',
          confirmation: 'Confirm the venue',
          dueAt: now + 7_200_000,
          closedAt: null,
          review,
          handling: 'open',
          canWait: true,
          decision: { state: 'act', reason: 'no-rule' },
        },
      ],
    }
    const followThrough = vi.fn(
      async (request: FollowThroughRequest): Promise<FollowThroughResult> => {
        if (request.kind === 'wait-for-review') {
          snapshot = {
            ...snapshot,
            items: snapshot.items.map((item) => ({
              ...item,
              handling: 'deferred',
              decision: { state: 'wait', basis: 'owner', until: occurrence.startsAt },
            })),
          }
        }
        if (request.kind === 'draft-now') {
          snapshot = {
            ...snapshot,
            items: snapshot.items.map((item) => ({
              ...item,
              handling: 'drafted',
              decision: { state: 'act', reason: 'owner-draft' },
            })),
          }
        }
        return { ok: true, data: { view: snapshot } }
      },
    )
    Object.defineProperty(window, 'desk', { configurable: true, value: { followThrough } })
    render(<FollowThroughViewScreen initialMode="sample" onBack={() => {}} />)
    const result = await screen.findByRole('region', { name: 'Confirm the venue' })
    expect(screen.getByText('Fictional sample')).toBeVisible()
    expect(followThrough.mock.calls.map(([request]) => request)).toEqual([
      { kind: 'read', mode: 'sample' },
    ])
    expect(within(result).queryByRole('textbox')).toBeNull()
    fireEvent.click(within(result).getByRole('button', { name: 'Wait for review' }))
    expect(await within(result).findByText('Wait for the linked review')).toBeVisible()
    expect(followThrough).toHaveBeenLastCalledWith({
      kind: 'wait-for-review',
      mode: 'sample',
      revision,
      itemId,
    })
    fireEvent.click(within(result).getByRole('button', { name: 'Draft a nudge' }))
    const draft = await within(result).findByRole('textbox', { name: /Local nudge draft/ })
    expect(draft).toHaveFocus()
    expect(followThrough).toHaveBeenLastCalledWith({
      kind: 'draft-now',
      mode: 'sample',
      revision,
      itemId,
    })
    expect(screen.queryByText(/Teach Nexuus/)).toBeNull()
    fireEvent.change(screen.getByRole('combobox', { name: 'Upcoming review occurrence' }), {
      target: { value: occurrence.id },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Link selected review' }))
    const message = 'Exact review occurrence linked to this project.'
    expect(await screen.findByText(message)).toHaveFocus()
    const projects = screen.getByRole('complementary', { name: 'Projects and confirmations' })
    fireEvent.click(within(projects).getByRole('button', { name: 'Support handoff' }))
    expect(screen.getByRole('heading', { name: 'Support handoff' })).toBeVisible()
    expect(screen.queryByText(message)).not.toBeInTheDocument()
    fireEvent.click(within(projects).getByRole('button', { name: 'Community event' }))
    expect(screen.queryByText(message)).not.toBeInTheDocument()
  })
})
