import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { EndpointView } from './endpoint-view'

describe('EndpointView', () => {
  it('starts on the first hosted provider and moves the selection when another is picked', () => {
    const onSelect = vi.fn()
    render(<EndpointView onSelect={onSelect} />)
    const select = screen.getByRole('combobox', { name: 'Provider' })
    expect(select).toHaveValue('openai')
    expect(screen.getByText(/OpenAI is selected\./)).toHaveTextContent(
      'It will need an API key when you connect it.',
    )

    fireEvent.change(select, { target: { value: 'ollama' } })

    expect(select).toHaveValue('ollama')
    const sentence = screen.getByText(/Ollama is selected\./)
    expect(sentence).toHaveTextContent('It runs on this machine and needs no key.')
    expect(screen.queryByText(/OpenAI is selected\./)).not.toBeInTheDocument()
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledWith('ollama')
    expect(
      screen.getByRole('option', { name: 'Ollama (this machine, no key needed)' }),
    ).toBeInTheDocument()
  })
})
