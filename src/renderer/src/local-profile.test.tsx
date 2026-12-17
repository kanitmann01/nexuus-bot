import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { LocalProfileResult } from '../../shared/ipc-contract'
import { LocalProfileSettings } from './local-profile'

const install = () => {
  let complete: (result: LocalProfileResult) => void = () => {}
  const pending = new Promise<LocalProfileResult>((resolve) => {
    complete = resolve
  })
  const save = vi.fn(() => pending)
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: {
      getLocalProfile: async () => ({
        ok: true,
        data: { name: 'A local desk', backgroundAi: false },
      }),
      saveLocalProfile: save,
    },
  })
  render(<LocalProfileSettings />)
  return { complete, save, panel: within(screen.getByRole('region', { name: 'Local desk' })) }
}

it('freezes consent while saving and only confirms the persisted response', async () => {
  const { complete, panel, save } = install()
  const consent = await panel.findByRole('checkbox', { name: 'Allow automatic AI' })
  const name = panel.getByLabelText('Desk name')
  fireEvent.click(consent)
  fireEvent.click(panel.getByRole('button', { name: 'Save local desk' }))
  expect(save).toHaveBeenCalledExactlyOnceWith({ name: 'A local desk', backgroundAi: true })
  expect(consent).toBeDisabled()
  expect(name).toBeDisabled()
  expect(panel.getByText('Last confirmed setting: automatic AI off.')).toBeVisible()
  consent.click()
  expect(consent).toBeChecked()
  expect(panel.getByRole('status')).toHaveTextContent('Saving local desk settings')
  await act(async () => complete({ ok: true, data: { name: 'A local desk', backgroundAi: true } }))
  expect(consent).toBeEnabled()
  expect(consent).toBeChecked()
  expect(panel.getByRole('status')).toHaveTextContent('Local desk settings saved.')
  expect(panel.getByRole('button', { name: 'Save local desk' })).toBeDisabled()
})

it('keeps pending edits distinct from last confirmed consent if save fails', async () => {
  const { complete, panel } = install()
  const consent = await panel.findByRole('checkbox', { name: 'Allow automatic AI' })
  fireEvent.click(consent)
  fireEvent.click(panel.getByRole('button', { name: 'Save local desk' }))
  await act(async () =>
    complete({ ok: false, error: { code: 'INTERNAL', message: 'Could not save.' } }),
  )
  expect(consent).toBeEnabled()
  expect(consent).toBeChecked()
  expect(panel.getByRole('alert')).toHaveTextContent('Could not save.')
  expect(panel.getByText('Last confirmed setting: automatic AI off.')).toBeVisible()
  expect(panel.queryByText('Local desk settings saved.')).toBeNull()
  expect(panel.getByRole('button', { name: 'Save local desk' })).toBeEnabled()
})
