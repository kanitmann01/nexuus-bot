import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { FollowThroughEntryResult } from '../../../shared/follow-through'
import { FollowThroughDeskEntry } from './follow-through-desk-entry'

const shape = (data: Extract<FollowThroughEntryResult, { ok: true }>['data']) => {
  const getFollowThroughEntry = vi.fn().mockResolvedValue({ ok: true, data })
  const followThrough = vi.fn()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getFollowThroughEntry, followThrough },
  })
  return { getFollowThroughEntry, followThrough }
}

it('offers one first action without seeding sample work or reading calendar', async () => {
  const api = shape({ hasPersonalProjects: false, openConfirmations: 0, hasSample: false })
  const open = vi.fn()
  render(<FollowThroughDeskEntry open={open} returnFocus={false} onFocusReturned={vi.fn()} />)
  const button = await screen.findByRole('button', { name: 'Start a follow-up' })
  expect(screen.getAllByRole('button')).toEqual([button])
  expect(api.getFollowThroughEntry).toHaveBeenCalledOnce()
  expect(api.followThrough).not.toHaveBeenCalled()
  fireEvent.click(button)
  expect(open).toHaveBeenCalledExactlyOnceWith({ mode: 'personal', reviewOpen: false })
  expect(api.followThrough).not.toHaveBeenCalled()
})

it('prefers actual open work and returns keyboard focus from the agent', async () => {
  shape({ hasPersonalProjects: true, openConfirmations: 2, hasSample: true })
  const open = vi.fn()
  const onFocusReturned = vi.fn()
  render(
    <FollowThroughDeskEntry open={open} returnFocus={true} onFocusReturned={onFocusReturned} />,
  )
  const button = await screen.findByRole('button', { name: 'Review follow-ups' })
  expect(button).toHaveFocus()
  expect(onFocusReturned).toHaveBeenCalledOnce()
  fireEvent.click(button)
  expect(open).toHaveBeenCalledExactlyOnceWith({ mode: 'personal', reviewOpen: true })
})

it('resumes only a previously opted-in sample when a desk has no personal projects', async () => {
  shape({ hasPersonalProjects: false, openConfirmations: 0, hasSample: true })
  const open = vi.fn()
  render(<FollowThroughDeskEntry open={open} returnFocus={false} onFocusReturned={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Continue the fictional follow-up' }))
  expect(open).toHaveBeenCalledExactlyOnceWith({ mode: 'sample', reviewOpen: false })
})
