import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { EndpointView } from './endpoint-view'

const renderView = (overrides: Partial<Parameters<typeof EndpointView>[0]> = {}) => {
  const onSave = vi.fn(async () => null as { field: 'base-url' | 'model'; message: string } | null)
  const onTest = vi.fn(async () => ({ ok: true as const }))
  const onOpenConsole = vi.fn(async () => true)
  render(
    <EndpointView
      baseUrl="https://api.openai.com/v1"
      model="gpt-4o-mini"
      onSave={onSave}
      onTest={onTest}
      onOpenConsole={onOpenConsole}
      {...overrides}
    />,
  )
  return { onSave, onTest, onOpenConsole }
}

describe('EndpointView', () => {
  it('starts on the provider behind the saved base URL and fills the URL when another is picked', () => {
    renderView()
    const provider = screen.getByRole('combobox', { name: 'Provider' })
    expect(provider).toHaveValue('openai')
    expect(screen.getByText(/OpenAI is selected\./)).toHaveTextContent(
      'It needs an API key from OpenAI Platform → API keys → Create new secret key.',
    )

    fireEvent.change(provider, { target: { value: 'ollama' } })

    expect(screen.getByRole('textbox', { name: 'Base URL' })).toHaveValue(
      'http://127.0.0.1:11434/v1',
    )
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

    expect(screen.getByRole('textbox', { name: 'Base URL' })).toHaveValue('')
    expect(screen.getByText(/Custom is selected\./)).toHaveTextContent(
      'Enter the base URL it should call and get its API key from your endpoint dashboard or administrator.',
    )
  })

  it('saves every changed endpoint field with one action', async () => {
    const { onSave } = renderView()

    fireEvent.change(screen.getByRole('textbox', { name: 'Base URL' }), {
      target: { value: 'https://next.example/v1' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: 'Model' }), {
      target: { value: 'next-model' },
    })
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

    const base = screen.getByRole('textbox', { name: 'Base URL' })
    const model = screen.getByRole('textbox', { name: 'Model' })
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

    fireEvent.change(screen.getByRole('textbox', { name: 'Base URL' }), {
      target: { value: 'https://next.example/v1' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }))

    expect(await screen.findByText('AI endpoint saved.')).toBeInTheDocument()
  })

  it('adopts pristine endpoint values but keeps a draft the user edited', () => {
    const onSave = vi.fn(async () => null)
    const onTest = vi.fn(async () => ({ ok: true as const }))
    const { rerender } = render(
      <EndpointView
        baseUrl="https://a.example/v1"
        model="first-model"
        onSave={onSave}
        onTest={onTest}
        onOpenConsole={async () => true}
      />,
    )

    fireEvent.change(screen.getByRole('textbox', { name: 'Base URL' }), {
      target: { value: 'https://typed.example/v1' },
    })
    rerender(
      <EndpointView
        baseUrl="https://b.example/v1"
        model="second-model"
        onSave={onSave}
        onTest={onTest}
        onOpenConsole={async () => true}
      />,
    )

    expect(screen.getByRole('textbox', { name: 'Base URL' })).toHaveValue(
      'https://typed.example/v1',
    )
    expect(screen.getByRole('textbox', { name: 'Model' })).toHaveValue('second-model')
  })

  it('disables the provider, URL and model while the endpoint master switch is off', () => {
    renderView({ disabled: true })

    expect(screen.getByRole('combobox', { name: 'Provider' })).toBeDisabled()
    expect(screen.getByRole('textbox', { name: 'Base URL' })).toBeDisabled()
    expect(screen.getByRole('textbox', { name: 'Model' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Save endpoint' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeDisabled()
    expect(screen.getByText(/Turn on AI calls/)).toBeInTheDocument()
  })

  it('tests the saved connection and reports when it connected', async () => {
    const { onTest } = renderView()

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))

    expect(await screen.findByText(/^Connected, checked \d{2}:\d{2}\.$/)).toBeInTheDocument()
    expect(onTest).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeEnabled()
  })

  it('reports a model failure beside the model field and keeps the values', async () => {
    const onTest = vi.fn(async () => ({
      ok: false as const,
      code: 'MODEL_INVALID_RESPONSE',
      message:
        'The AI provider does not recognise the model "gpt-4o-mini" (HTTP 404); check the model name in settings.',
      field: 'model' as const,
    }))
    renderView({ onTest })

    const base = screen.getByRole('textbox', { name: 'Base URL' })
    const model = screen.getByRole('textbox', { name: 'Model' })
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('gpt-4o-mini')
    expect(alert).toHaveAttribute('data-error-code', 'MODEL_INVALID_RESPONSE')
    expect(model).toHaveAttribute('aria-invalid', 'true')
    expect(model).toHaveAttribute('aria-describedby', alert.id)
    expect(base).toHaveValue('https://api.openai.com/v1')
    expect(model).toHaveValue('gpt-4o-mini')
  })

  it('ends the test with a message when the bridge rejects the call', async () => {
    const onTest = vi.fn(async () => {
      throw new Error('bridge gone')
    })
    renderView({ onTest })

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The main process did not respond. Try again.',
    )
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeEnabled()
  })

  it('keeps focus and announces the wait while the test runs', async () => {
    let resolveTest: (result: { ok: true }) => void = () => {}
    const onTest = vi.fn(
      () =>
        new Promise<{ ok: true }>((resolve) => {
          resolveTest = resolve
        }),
    )
    renderView({ onTest })

    const button = screen.getByRole('button', { name: 'Test connection' })
    button.focus()
    fireEvent.click(button)

    expect(button).toHaveFocus()
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByText(/^Testing the connection… up to 30 seconds\.$/)).toBeInTheDocument()

    resolveTest({ ok: true })
    expect(await screen.findByText(/^Connected, checked \d{2}:\d{2}\.$/)).toBeInTheDocument()
    expect(button).not.toHaveAttribute('aria-busy')
  })

  it.each([
    ['MODEL_NOT_CONFIGURED', 'An AI key is needed; add it in settings.'],
    ['MODEL_TIMEOUT', 'The AI provider did not answer within 30 seconds (timeout).'],
    ['MODEL_RATE_LIMITED', 'The AI provider is rate limiting requests (HTTP 429).'],
    ['MODEL_PROVIDER_ERROR', 'The AI provider failed on its own side (HTTP 500).'],
  ])('renders %s beside the form instead of blaming a field', async (code, message) => {
    const onTest = vi.fn(async () => ({ ok: false as const, code, message }))
    renderView({ onTest })

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-error-code', code)
    expect(alert.closest('[data-endpoint-field]')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Base URL' })).not.toHaveAttribute('aria-invalid')
    expect(screen.getByRole('textbox', { name: 'Model' })).not.toHaveAttribute('aria-invalid')
  })

  it('places a base URL failure inside the Base URL field group', async () => {
    const onTest = vi.fn(async () => ({
      ok: false as const,
      code: 'MODEL_INVALID_RESPONSE',
      message: 'The AI provider answered HTTP 404; the base URL is likely not the API base.',
      field: 'base-url' as const,
    }))
    renderView({ onTest })

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))

    const alert = await screen.findByRole('alert')
    expect(screen.getByRole('textbox', { name: 'Base URL' })).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(screen.getByRole('textbox', { name: 'Base URL' })).toHaveAttribute(
      'aria-describedby',
      alert.id,
    )
    expect(alert.closest('[data-endpoint-field]')).toHaveAttribute(
      'data-endpoint-field',
      'base-url',
    )
  })

  it('clears a connected result when the saved endpoint or the key draft changes', async () => {
    const onSave = vi.fn(async () => null)
    const onTest = vi.fn(async () => ({ ok: true as const }))
    const { rerender } = render(
      <EndpointView
        baseUrl="https://a.example/v1"
        model="first-model"
        onSave={onSave}
        onTest={onTest}
        onOpenConsole={async () => true}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))
    expect(await screen.findByText(/^Connected/)).toBeInTheDocument()

    rerender(
      <EndpointView
        baseUrl="https://b.example/v1"
        model="first-model"
        onSave={onSave}
        onTest={onTest}
        onOpenConsole={async () => true}
      />,
    )
    expect(screen.queryByText(/^Connected/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))
    expect(await screen.findByText(/^Connected/)).toBeInTheDocument()

    rerender(
      <EndpointView
        baseUrl="https://b.example/v1"
        model="first-model"
        onSave={onSave}
        onTest={onTest}
        onOpenConsole={async () => true}
        testBlocked="Save the AI key before testing."
      />,
    )
    expect(screen.queryByText(/^Connected/)).not.toBeInTheDocument()
  })

  it('does not test a draft or a blocked connection, and says why for a blocked key', () => {
    renderView({ testBlocked: 'Save the AI key before testing.' })

    expect(screen.getByRole('button', { name: 'Test connection' })).toBeDisabled()
    expect(screen.getByText('Save the AI key before testing.')).toBeInTheDocument()

    fireEvent.change(screen.getByRole('textbox', { name: 'Model' }), {
      target: { value: 'draft-model' },
    })
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeDisabled()
  })

  it.each([
    {
      id: 'openai',
      name: 'OpenAI',
      keyLocation: 'OpenAI Platform → API keys → Create new secret key',
    },
    {
      id: 'anthropic-compat',
      name: 'Anthropic (compatibility)',
      keyLocation: 'Anthropic Console → Settings → API keys',
    },
    {
      id: 'openrouter',
      name: 'OpenRouter',
      keyLocation: 'OpenRouter → Settings → Keys',
    },
    {
      id: 'groq',
      name: 'Groq',
      keyLocation: 'Groq Console → API Keys',
    },
    {
      id: 'together',
      name: 'Together',
      keyLocation: 'Together AI → Settings → API Keys',
    },
    {
      id: 'gemini',
      name: 'Google Gemini',
      keyLocation: 'Google AI Studio → Get API key',
    },
    {
      id: 'deepseek',
      name: 'DeepSeek',
      keyLocation: 'DeepSeek Platform → API keys',
    },
    {
      id: 'mistral',
      name: 'Mistral',
      keyLocation: 'Mistral Console → API keys',
    },
    {
      id: 'opencode',
      name: 'OpenCode Go',
      keyLocation: 'OpenCode Console → Go',
    },
  ])(
    'shows key-finding guidance and asks main for the console page of hosted provider $name',
    ({ id, name, keyLocation }) => {
      const { onOpenConsole } = renderView()

      fireEvent.change(screen.getByRole('combobox', { name: 'Provider' }), {
        target: { value: id },
      })

      const guidance = screen.getByText(
        new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is selected\\.`),
      )
      expect(guidance).toHaveTextContent(`It needs an API key from ${keyLocation}.`)
      expect(guidance).not.toHaveTextContent(/keychain|OS storage|egress/i)

      fireEvent.click(screen.getByRole('button', { name: `Open ${name} API keys` }))
      expect(onOpenConsole).toHaveBeenCalledWith(id)
      expect(screen.queryByRole('link')).not.toBeInTheDocument()
    },
  )

  it('clears a refusal when the provider changes', async () => {
    const onOpenConsole = vi.fn(async () => false)
    renderView({ onOpenConsole })

    fireEvent.click(screen.getByRole('button', { name: 'Open OpenAI API keys' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That provider page is not available, so nothing was opened.',
    )
    expect(onOpenConsole).toHaveBeenCalledWith('openai')

    fireEvent.change(screen.getByRole('combobox', { name: 'Provider' }), {
      target: { value: 'ollama' },
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each([
    { id: 'ollama', name: 'Ollama' },
    { id: 'lmstudio', name: 'LM Studio' },
    { id: 'vllm', name: 'vLLM' },
  ])(
    'hides the console action and states no key is needed for local provider $name',
    ({ id, name }) => {
      renderView()

      fireEvent.change(screen.getByRole('combobox', { name: 'Provider' }), {
        target: { value: id },
      })

      const guidance = screen.getByText(new RegExp(`${name} is selected\\.`))
      expect(guidance).toHaveTextContent('It runs on this machine and needs no key.')
      expect(guidance).not.toHaveTextContent(/API key/)
      expect(screen.queryByRole('button', { name: /API keys/ })).not.toBeInTheDocument()
    },
  )

  it('shows endpoint dashboard/administrator key guidance without a console action for Custom', () => {
    renderView()

    fireEvent.change(screen.getByRole('combobox', { name: 'Provider' }), {
      target: { value: 'custom' },
    })

    const guidance = screen.getByText(/Custom is selected\./)
    expect(guidance).toHaveTextContent(
      'Enter the base URL it should call and get its API key from your endpoint dashboard or administrator.',
    )
    expect(screen.queryByRole('button', { name: /API keys/ })).not.toBeInTheDocument()
  })
})
