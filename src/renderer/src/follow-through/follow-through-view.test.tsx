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
    expect(screen.getByText(/You can link any future fictional review now/)).toBeVisible()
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

it.each([
  { reviewOpen: true, hasOpen: true, expected: 'Active project' },
  { reviewOpen: false, hasOpen: true, expected: 'Older project' },
  { reviewOpen: true, hasOpen: false, expected: 'Older project' },
])(
  'initially selects $expected (Desk review $reviewOpen, open item $hasOpen)',
  async (testCase) => {
    const now = Date.now()
    const review = { status: 'unlinked' } as const
    const learning = { status: 'observing', items: 0, reviews: 0 } as const
    const snapshot: FollowThroughView = {
      mode: 'personal',
      revision: '7af00000-0000-4000-8000-000000000001',
      checkedAt: now,
      learningEnabled: true,
      calendar: 'missing',
      choices: [],
      projects: [
        { id: 'older', name: 'Older project', review, learning },
        { id: 'active', name: 'Active project', review, learning },
      ],
      items: [
        {
          id: 'example',
          projectId: 'active',
          kind: 'external-confirmation',
          confirmation: 'Confirm the next owner',
          dueAt: now + 3600000,
          closedAt: testCase.hasOpen ? null : now - 1,
          review,
          handling: testCase.hasOpen ? 'open' : 'closed',
          canWait: false,
          decision: testCase.hasOpen ? { state: 'act', reason: 'no-rule' } : { state: 'closed' },
        },
      ],
    }
    const followThrough = vi.fn().mockResolvedValue({ ok: true, data: { view: snapshot } })
    Object.defineProperty(window, 'desk', { configurable: true, value: { followThrough } })
    render(<FollowThroughViewScreen reviewOpenOnArrival={testCase.reviewOpen} onBack={() => {}} />)
    expect(await screen.findByRole('heading', { name: testCase.expected })).toBeVisible()
    const projects = within(
      screen.getByRole('complementary', { name: 'Projects and confirmations' }),
    )
    expect(projects.getByRole('button', { name: testCase.expected })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    const opposite = testCase.expected === 'Older project' ? 'Active project' : 'Older project'
    fireEvent.click(projects.getByRole('button', { name: opposite }))
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await screen.findByText('Follow-through checked against current local evidence.')
    expect(projects.getByRole('button', { name: opposite })).toHaveAttribute('aria-pressed', 'true')
  },
)

const pastReview = 'The linked review has already started. Confirm the next step'
it.each([
  {
    mode: 'sample',
    calendar: 'ready',
    hasFuture: false,
    reviewStatus: 'past',
    message: /The fictional reviews have passed. Your sample work is still saved/,
    evidence: `${pastReview}.`,
  },
  {
    mode: 'sample',
    calendar: 'ready',
    hasFuture: true,
    reviewStatus: 'past',
    message: /You can link any future fictional review now/,
    evidence: `${pastReview} or link a new review.`,
  },
  {
    mode: 'sample',
    calendar: 'ready',
    hasFuture: false,
    reviewStatus: 'changed',
    message: /The fictional reviews have passed. Your sample work is still saved/,
    evidence: 'The linked occurrence changed, moved, disappeared, or no longer resolves uniquely.',
  },
  {
    mode: 'sample',
    calendar: 'unavailable',
    hasFuture: false,
    reviewStatus: 'past',
    message: /No fictional review is available right now/,
    evidence: `${pastReview} or link a new review.`,
  },
  {
    mode: 'personal',
    calendar: 'missing',
    hasFuture: false,
    reviewStatus: 'past',
    message: /Use a fresh calendar export with a time zone and explicit event identifiers/,
    evidence: `${pastReview} or link a new review.`,
  },
] as const)(
  'explains $reviewStatus review evidence in $mode mode ($calendar, future=$hasFuture)',
  async (scenario) => {
    const at = Date.now()
    const review = { status: scenario.reviewStatus }
    const snapshot: FollowThroughView = {
      mode: scenario.mode,
      revision: '7af00000-0000-4000-8000-000000000001',
      checkedAt: at,
      learningEnabled: true,
      calendar: scenario.calendar,
      choices: scenario.hasFuture
        ? [
            {
              id: 'f'.repeat(64),
              title: 'Future fictional review',
              sourceLabel: 'Fictional calendar',
              startsAt: at + 3_600_000,
              sample: true,
            },
          ]
        : [],
      projects: [
        {
          id: 'example',
          name: 'Example project',
          review,
          learning: { status: 'observing', items: 0, reviews: 0 },
        },
      ],
      items: [
        {
          id: 'pending',
          projectId: 'example',
          kind: 'external-confirmation',
          confirmation: 'Example confirmation',
          dueAt: at + 7_200_000,
          closedAt: null,
          review,
          handling: 'deferred',
          canWait: false,
          decision: { state: 'review', reason: scenario.reviewStatus },
        },
      ],
    }
    const followThrough = vi.fn().mockResolvedValue({ ok: true, data: { view: snapshot } })
    Object.defineProperty(window, 'desk', { configurable: true, value: { followThrough } })
    render(
      <FollowThroughViewScreen
        initialMode={scenario.mode}
        onBack={() => {}}
        openCalendar={() => {}}
      />,
    )
    const picker = within(await screen.findByRole('region', { name: 'Project review' }))
    expect(picker.getByText(scenario.message)).toBeVisible()
    expect(picker.getByText(scenario.evidence, { exact: true })).toBeVisible()

    const item = within(screen.getByRole('region', { name: 'Example confirmation' }))
    expect(item.getByText(scenario.evidence, { exact: true, selector: 'dd' })).toBeVisible()
    fireEvent.click(item.getByText('Why this recommendation?'))
    expect(item.getByText(scenario.evidence, { exact: true, selector: 'p' })).toBeVisible()

    if (scenario.mode === 'sample') {
      expect(picker.queryByText(/fresh calendar export/i)).not.toBeInTheDocument()
      expect(picker.queryByRole('button', { name: 'Open Calendar' })).not.toBeInTheDocument()
    } else {
      expect(picker.getByRole('button', { name: 'Open Calendar' })).toBeVisible()
    }
    expect(followThrough).toHaveBeenCalledExactlyOnceWith({ kind: 'read', mode: scenario.mode })
  },
)
