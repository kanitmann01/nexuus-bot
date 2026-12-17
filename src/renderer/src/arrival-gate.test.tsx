import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArrivalGetResult } from '../../shared/ipc-contract'
import { FirstRunGate } from './arrival-gate'

vi.mock('./onboarding-modal', () => ({
  OnboardingModal: ({ onComplete, onClose }: { onComplete: () => void; onClose: () => void }) => (
    <>
      <button type="button" onClick={onComplete}>
        Finish setup
      </button>
      <button type="button" onClick={onClose}>
        Close setup
      </button>
    </>
  ),
}))

const getArrivalState = vi.fn(
  async (): Promise<ArrivalGetResult> => ({ ok: true, data: { completed: false } }),
)

beforeEach(() => {
  getArrivalState.mockReset()
  getArrivalState.mockResolvedValue({ ok: true, data: { completed: false } })
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getArrivalState },
  })
})

const renderGate = (): void => {
  render(
    <FirstRunGate>
      <p>Desk shell</p>
    </FirstRunGate>,
  )
}

describe('FirstRunGate', () => {
  it('does not mount the desk while new setup is open', async () => {
    renderGate()

    expect(await screen.findByRole('button', { name: 'Finish setup' })).toBeInTheDocument()
    expect(screen.queryByText('Desk shell')).not.toBeInTheDocument()
    expect(getArrivalState).toHaveBeenCalledTimes(1)
  })

  it('goes straight to the desk when the completion marker is stored', async () => {
    getArrivalState.mockResolvedValue({ ok: true, data: { completed: true } })

    renderGate()

    expect(await screen.findByText('Desk shell')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Finish setup' })).not.toBeInTheDocument()
  })

  it('shows the typed error and retries the check', async () => {
    getArrivalState
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
      })
      .mockResolvedValueOnce({ ok: true, data: { completed: true } })

    renderGate()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The app could not complete the request.')
    expect(alert).toHaveAttribute('data-error-code', 'INTERNAL')

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByText('Desk shell')).toBeInTheDocument()
    expect(getArrivalState).toHaveBeenCalledTimes(2)
  })

  it('hands the desk back when the modal is closed with Escape', async () => {
    renderGate()

    fireEvent.click(await screen.findByRole('button', { name: 'Close setup' }))
    expect(screen.getByText('Desk shell')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Desk tour' })).not.toBeInTheDocument()
    expect(getArrivalState).toHaveBeenCalledTimes(1)
  })

  it('offers the tour only after successful completion', async () => {
    renderGate()

    fireEvent.click(await screen.findByRole('button', { name: 'Finish setup' }))

    expect(screen.queryByRole('button', { name: 'Finish setup' })).not.toBeInTheDocument()
    expect(screen.getByText('Desk shell')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Desk tour' })).toBeVisible()
    expect(getArrivalState).toHaveBeenCalledTimes(1)
  })
})
