import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { DeskTourGate, DeskTourLauncher } from './desk-tour'

function mount(offerOnMount: boolean) {
  const bridgeAccess = vi.fn()
  Object.defineProperty(window, 'desk', { configurable: true, get: bridgeAccess })
  render(
    <DeskTourGate offerOnMount={offerOnMount}>
      <DeskTourLauncher />
    </DeskTourGate>,
  )
  return bridgeAccess
}

it('walks three real workflows, supports reversing and traps keyboard focus', () => {
  const bridgeAccess = mount(true)
  const dialog = within(screen.getByRole('dialog', { name: 'Desk tour' }))
  const skip = dialog.getByRole('button', { name: 'Skip tour' })
  const next = dialog.getByRole('button', { name: 'Next' })
  const start = dialog.getByRole('heading', { name: 'See what changed on Desk' })
  expect(start).toHaveFocus()
  expect(dialog.getByText(/Use the sample desk when that option is available/)).toBeVisible()
  fireEvent.keyDown(start, { key: 'Tab', shiftKey: true })
  expect(next).toHaveFocus()
  fireEvent.keyDown(next, { key: 'Tab' })
  expect(skip).toHaveFocus()
  fireEvent.click(next)
  expect(dialog.getByRole('heading', { name: 'Open the source' })).toHaveFocus()
  fireEvent.click(dialog.getByRole('button', { name: 'Back' }))
  expect(start).toHaveFocus()
  fireEvent.click(next)
  fireEvent.click(next)
  expect(dialog.getByRole('heading', { name: 'Build a briefing you can review' })).toHaveFocus()
  fireEvent.click(dialog.getByRole('button', { name: 'Done' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('button', { name: 'Take the tour' })).toHaveFocus()
  expect(bridgeAccess).not.toHaveBeenCalled()
})

it('offers replay without prompting and Escape returns focus to the launcher', () => {
  const bridgeAccess = mount(false)
  expect(screen.queryByRole('dialog')).toBeNull()
  const launcher = screen.getByRole('button', { name: 'Take the tour' })
  fireEvent.click(launcher)
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(launcher).toHaveFocus()
  fireEvent.click(launcher)
  fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))
  expect(launcher).toHaveFocus()
  expect(bridgeAccess).not.toHaveBeenCalled()
})
