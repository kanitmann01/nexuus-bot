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
  it('shows the setup modal over the desk when setup has not been completed', async () => {
    renderGate()

    expect(await screen.findByRole('button', { name: 'Finish setup' })).toBeInTheDocument()
    expect(screen.getByText('Desk shell')).toBeInTheDocument()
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

    const wrapper = (await screen.findByText('Desk shell')).parentElement
    expect(wrapper).toHaveAttribute('inert')

    fireEvent.click(screen.getByRole('button', { name: 'Close setup' }))

    expect(wrapper).not.toHaveAttribute('inert')
    expect(getArrivalState).toHaveBeenCalledTimes(1)
  })

  it('closes the modal after completion without asking again', async () => {
    renderGate()

    fireEvent.click(await screen.findByRole('button', { name: 'Finish setup' }))

    expect(screen.queryByRole('button', { name: 'Finish setup' })).not.toBeInTheDocument()
    expect(screen.getByText('Desk shell')).toBeInTheDocument()
    expect(getArrivalState).toHaveBeenCalledTimes(1)
  })
})
