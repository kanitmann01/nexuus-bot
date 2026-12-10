import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { EndpointView } from './endpoint-view'

const renderView = (overrides: Partial<Parameters<typeof EndpointView>[0]> = {}) => {
  const onSave = vi.fn()
  render(
    <EndpointView
      baseUrl="https://api.openai.com/v1"
      model="gpt-4o-mini"
      onSave={onSave}
      {...overrides}
    />,
  )
  return onSave
}

describe('EndpointView', () => {
  it('starts on the provider behind the saved base URL and fills the URL when another is picked', () => {
    renderView()
    const provider = screen.getByRole('combobox', { name: 'Provider' })
    expect(provider).toHaveValue('openai')
    expect(screen.getByText(/OpenAI is selected\./)).toHaveTextContent(
      'It will need an API key when you connect it.',
    )

    fireEvent.change(provider, { target: { value: 'ollama' } })

    expect(screen.getByLabelText('Base URL')).toHaveValue('http://127.0.0.1:11434/v1')
    const sentence = screen.getByText(/Ollama is selected\./)
    expect(sentence).toHaveTextContent('It runs on this machine and needs no key.')
    expect(
      screen.getByRole('option', { name: 'Ollama (this machine, no key needed)' }),
    ).toBeInTheDocument()
  })

  it('saves the base URL and the model only from their own actions', () => {
    const onSave = renderView()

    fireEvent.change(screen.getByLabelText('Base URL'), {
      target: { value: 'https://next.example/v1' },
    })
    expect(onSave).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save base URL' }))
    expect(onSave).toHaveBeenCalledWith('llm_base', 'https://next.example/v1')

    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'next-model' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save model' }))
    expect(onSave).toHaveBeenCalledWith('llm_model', 'next-model')
  })

  it('disables the provider, URL and model while the endpoint master switch is off', () => {
    renderView({ disabled: true })

    expect(screen.getByRole('combobox', { name: 'Provider' })).toBeDisabled()
    expect(screen.getByLabelText('Base URL')).toBeDisabled()
    expect(screen.getByLabelText('Model')).toBeDisabled()
    expect(screen.getByText(/Turn on AI calls/)).toBeInTheDocument()
  })
})
