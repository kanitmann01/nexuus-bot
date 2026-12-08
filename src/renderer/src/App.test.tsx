import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { App } from './App'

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
})
