import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppGetVersionResult, AppInfo } from '../../shared/ipc-contract'
import { App } from './App'

const appInfo: AppInfo = {
  version: '1.2.3',
  electron: '45.6.1',
  chrome: '140.0.0.0',
  node: '24.0.0',
  platform: 'win32',
}

const getVersion = vi.fn(async (): Promise<AppGetVersionResult> => ({ ok: true, data: appInfo }))

beforeEach(() => {
  getVersion.mockClear()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getVersion },
  })
})

describe('desk shell', () => {
  it('opens on the desk view with the rail visible', () => {
    render(<App />)

    expect(screen.getByRole('navigation', { name: 'Desk navigation' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Desk' })).toBeInTheDocument()
  })

  it('switches the content area when a rail item is chosen', () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: 'Memory' }))

    expect(screen.getByRole('heading', { level: 1, name: 'Memory' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Memory' })).toHaveAttribute('aria-current', 'page')
  })

  it('shows the version reported by the main process in the footer', async () => {
    render(<App />)

    expect(await screen.findByText('Version 1.2.3')).toBeInTheDocument()
    expect(getVersion).toHaveBeenCalledTimes(1)
  })
})
