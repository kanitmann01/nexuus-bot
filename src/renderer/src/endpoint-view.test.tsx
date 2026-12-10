import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { EndpointView } from './endpoint-view'

const renderView = (overrides: Partial<Parameters<typeof EndpointView>[0]> = {}) => {
  const onSave = vi.fn(async () => null as { field: 'base-url' | 'model'; message: string } | null)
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

  it('clears the URL draft when Custom is picked', () => {
    renderView()

    fireEvent.change(screen.getByRole('combobox', { name: 'Provider' }), {
      target: { value: 'custom' },
    })

    expect(screen.getByLabelText('Base URL')).toHaveValue('')
    expect(screen.getByText(/Custom is selected\./)).toHaveTextContent(
      'Enter the base URL it should call.',
    )
  })

  it('saves every changed endpoint field with one action', async () => {
    const onSave = renderView()

    fireEvent.change(screen.getByLabelText('Base URL'), {
      target: { value: 'https://next.example/v1' },
    })
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'next-model' } })
    expect(screen.getByText('Unsaved changes.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }))

    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({
        baseUrl: 'https://next.example/v1',
        model: 'next-model',
      }),
    )
  })

  it('shows a refusal beside the field that caused it and keeps the drafts', async () => {
    const onSave = vi.fn(async () => ({
      field: 'model' as const,
      message: 'Enter a model name.',
    }))
    renderView({ onSave })

    const base = screen.getByLabelText('Base URL')
    const model = screen.getByLabelText('Model')
    fireEvent.change(base, { target: { value: 'https://next.example/v1' } })
    fireEvent.change(model, { target: { value: 'next model' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Enter a model name.')
    expect(base).not.toHaveAttribute('aria-invalid')
    expect(model).toHaveAttribute('aria-invalid', 'true')
    expect(model).toHaveAttribute('aria-describedby', alert.id)
    expect(base).toHaveValue('https://next.example/v1')
    expect(model).toHaveValue('next model')
  })

  it('confirms the save beside the control', async () => {
    renderView()

    fireEvent.change(screen.getByLabelText('Base URL'), {
      target: { value: 'https://next.example/v1' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }))

    expect(await screen.findByText('AI endpoint saved.')).toBeInTheDocument()
  })

  it('adopts pristine endpoint values but keeps a draft the user edited', () => {
    const onSave = vi.fn(async () => null)
    const { rerender } = render(
      <EndpointView baseUrl="https://a.example/v1" model="first-model" onSave={onSave} />,
    )

    fireEvent.change(screen.getByLabelText('Base URL'), {
      target: { value: 'https://typed.example/v1' },
    })
    rerender(<EndpointView baseUrl="https://b.example/v1" model="second-model" onSave={onSave} />)

    expect(screen.getByLabelText('Base URL')).toHaveValue('https://typed.example/v1')
    expect(screen.getByLabelText('Model')).toHaveValue('second-model')
  })

  it('disables the provider, URL and model while the endpoint master switch is off', () => {
    renderView({ disabled: true })

    expect(screen.getByRole('combobox', { name: 'Provider' })).toBeDisabled()
    expect(screen.getByLabelText('Base URL')).toBeDisabled()
    expect(screen.getByLabelText('Model')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Save endpoint' })).toBeDisabled()
    expect(screen.getByText(/Turn on AI calls/)).toBeInTheDocument()
  })
})
