import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { type DecisionItem, DecisionWorkspace, LearningControls } from './decision-workspace'

const time = Date.UTC(2026, 11, 19, 15)
const item: DecisionItem = {
  id: 'mock-confirmation',
  confirmation: 'Confirm the venue',
  dueAt: time + 86_400_000,
  handling: 'open',
  canWait: true,
  decision: { state: 'act', reason: 'no-rule' },
}
const evidence = {
  status: 'current' as const,
  occurrence: {
    id: 'mock-occurrence',
    title: 'Venue review',
    startsAt: time,
    sourceLabel: 'fixture.ics',
    sample: true,
  },
}

describe('Follow-through decision workspace (mocked renderer props)', () => {
  it('shows two neutral decisions, and opens an editable draft only after the recorded decision', () => {
    const draft = vi.fn()
    const wait = vi.fn()
    const props = {
      item,
      projectName: 'Community event',
      review: evidence,
      learning: { status: 'observing' as const, items: 0, reviews: 0 },
      busy: false,
      uncertain: false,
      onDraft: draft,
      onWait: wait,
    }
    const { rerender } = render(<DecisionWorkspace {...props} />)
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(draft).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Wait for review' }))
    expect(wait).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Draft a nudge' }))
    expect(draft).toHaveBeenCalledOnce()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    rerender(
      <DecisionWorkspace
        {...props}
        item={{ ...item, handling: 'drafted', decision: { state: 'act', reason: 'owner-draft' } }}
        focusDraft
      />,
    )
    const field = screen.getByRole('textbox', { name: /local nudge draft/i })
    expect(field).toHaveFocus()
    fireEvent.change(field, { target: { value: 'Owner draft' } })
    expect(field).toHaveValue('Owner draft')
  })

  it('shows linked evidence and learned scope, but refuses to present stale Wait as safe', () => {
    render(
      <DecisionWorkspace
        item={{ ...item, decision: { state: 'wait', basis: 'learned', until: time } }}
        projectName="Community event"
        review={evidence}
        learning={{ status: 'learned', items: 2, reviews: 2 }}
        busy={false}
        uncertain
        onDraft={vi.fn()}
        onWait={vi.fn()}
      />,
    )
    expect(screen.getByText('Check the review again')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Wait for review' })).toBeDisabled()
    expect(screen.getByText(/Venue review.*fixture.ics/)).toBeVisible()
    fireEvent.click(screen.getByText('Why this recommendation?'))
    expect(screen.getByText(/scoped to this project: 2 matching choices/)).toBeVisible()
  })

  it('separates undo from disabling and requires a second step to forget', () => {
    const undo = vi.fn()
    const setting = vi.fn()
    const forget = vi.fn()
    render(
      <LearningControls
        scope="sample"
        learning={{ status: 'learned', items: 2, reviews: 2 }}
        enabled
        busy={false}
        onUndo={undo}
        onSetting={setting}
        onForget={forget}
      />,
    )
    fireEvent.click(screen.getByText('Learning and control'))
    expect(screen.getByText('These settings affect only the fictional sample.')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Undo project learning' }))
    fireEvent.click(screen.getByRole('button', { name: 'Turn learning off' }))
    expect(undo).toHaveBeenCalledOnce()
    expect(setting).toHaveBeenCalledWith(false)
    fireEvent.click(screen.getByRole('button', { name: 'Forget learned preferences' }))
    expect(forget).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Forget learning' }))
    expect(forget).toHaveBeenCalledOnce()
  })
})
