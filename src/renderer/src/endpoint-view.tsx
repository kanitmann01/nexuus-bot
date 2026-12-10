import { type JSX, useEffect, useId, useState } from 'react'

interface ProviderOption {
  readonly id: string
  readonly name: string
  readonly baseUrl: string
}

/**
 * The provider catalogue from #177. The base URLs are editable defaults, not a
 * promise that a hosted provider speaks the OpenAI-compatible protocol at that
 * exact path; the field below the select is the source of truth.
 */
const CATALOGUE: ReadonlyArray<{
  readonly label: string
  readonly local: boolean
  readonly options: readonly ProviderOption[]
}> = [
  {
    label: 'Hosted providers',
    local: false,
    options: [
      { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
      {
        id: 'anthropic-compat',
        name: 'Anthropic (compatibility)',
        baseUrl: 'https://api.anthropic.com/v1',
      },
      { id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
      { id: 'groq', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' },
      { id: 'together', name: 'Together', baseUrl: 'https://api.together.xyz/v1' },
      {
        id: 'gemini',
        name: 'Google Gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      },
      { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
      { id: 'mistral', name: 'Mistral', baseUrl: 'https://api.mistral.ai/v1' },
      { id: 'opencode', name: 'OpenCode Go', baseUrl: 'https://opencode.ai/zen/v1' },
    ],
  },
  {
    label: 'Local servers, no key needed',
    local: true,
    options: [
      { id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
      { id: 'lmstudio', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
      { id: 'vllm', name: 'vLLM', baseUrl: 'http://127.0.0.1:8000/v1' },
    ],
  },
  {
    label: 'Custom',
    local: false,
    options: [{ id: 'custom', name: 'Custom', baseUrl: '' }],
  },
]

/** Identify a provider in the endpoint catalogue. */
export type EndpointId = (typeof CATALOGUE)[number]['options'][number]['id']

const ENTRIES = CATALOGUE.flatMap((group) =>
  group.options.map((option) => ({ ...option, local: group.local })),
)

const normalise = (value: string): string => value.trim().replace(/\/+$/, '')

/** The catalogue entry whose default URL is in use, or Custom for anything else. */
const providerFor = (baseUrl: string): ProviderOption & { local: boolean } => {
  const match = ENTRIES.find(
    (entry) => entry.baseUrl !== '' && normalise(entry.baseUrl) === normalise(baseUrl),
  )
  return match ?? { id: 'custom', name: 'Custom', baseUrl: '', local: false }
}

const FIELD =
  'min-w-0 flex-1 rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-60'
const BUTTON =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-50'

export interface EndpointViewProps {
  readonly baseUrl: string
  readonly model: string
  readonly disabled?: boolean
  readonly onSave: (key: 'llm_base' | 'llm_model', value: string) => Promise<void> | void
}

/**
 * The one endpoint control: pick a provider from #177's catalogue, then edit
 * and save the base URL and model it talks to. It replaces the raw text rows so
 * the connection reads as one thing, and every field is disabled while the
 * `endpoint_enabled` master switch is off.
 */
export function EndpointView({
  baseUrl,
  model,
  disabled = false,
  onSave,
}: EndpointViewProps): JSX.Element {
  const providerId = useId()
  const baseId = useId()
  const modelId = useId()
  const [baseDraft, setBaseDraft] = useState(baseUrl)
  const [modelDraft, setModelDraft] = useState(model)
  useEffect(() => setBaseDraft(baseUrl), [baseUrl])
  useEffect(() => setModelDraft(model), [model])

  const current = providerFor(baseDraft)
  const baseDirty = baseDraft !== baseUrl
  const modelDirty = modelDraft !== model

  return (
    <div className="flex flex-col gap-3" data-endpoint-control>
      <div className="flex flex-col gap-1">
        <label htmlFor={providerId} className="text-sm">
          Provider
        </label>
        <select
          id={providerId}
          value={current.id}
          disabled={disabled}
          className={FIELD}
          onChange={(event) => {
            const next = ENTRIES.find((entry) => entry.id === event.target.value)
            if (next && next.baseUrl !== '') setBaseDraft(next.baseUrl)
          }}
        >
          {CATALOGUE.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                  {group.local ? ' (this machine, no key needed)' : ''}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <p aria-live="polite" className="m-0 text-xs leading-relaxed text-[var(--muted)]">
          {current.name} is selected.{' '}
          {current.local
            ? 'It runs on this machine and needs no key.'
            : current.id === 'custom'
              ? 'Enter the base URL it should call.'
              : 'It will need an API key when you connect it.'}
        </p>
      </div>

      <div className="flex flex-col gap-1" data-endpoint-field="base-url">
        <label htmlFor={baseId} className="text-sm">
          Base URL
        </label>
        <div className="flex items-center gap-2">
          <input
            id={baseId}
            type="url"
            className={FIELD}
            placeholder="https://provider.example/v1"
            value={baseDraft}
            disabled={disabled}
            onChange={(event) => setBaseDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && baseDirty && !disabled)
                void onSave('llm_base', baseDraft)
            }}
          />
          <button
            type="button"
            className={BUTTON}
            disabled={disabled || !baseDirty}
            onClick={() => void onSave('llm_base', baseDraft)}
          >
            Save base URL
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-1" data-endpoint-field="model">
        <label htmlFor={modelId} className="text-sm">
          Model
        </label>
        <div className="flex items-center gap-2">
          <input
            id={modelId}
            className={FIELD}
            placeholder="gpt-4o-mini"
            value={modelDraft}
            disabled={disabled}
            onChange={(event) => setModelDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && modelDirty && !disabled)
                void onSave('llm_model', modelDraft)
            }}
          />
          <button
            type="button"
            className={BUTTON}
            disabled={disabled || !modelDirty}
            onClick={() => void onSave('llm_model', modelDraft)}
          >
            Save model
          </button>
        </div>
      </div>

      {disabled ? (
        <p className="m-0 text-xs leading-relaxed text-[var(--muted)]" data-setting-parent-off>
          Turn on AI calls (assistant and research) to use this.
        </p>
      ) : null}
    </div>
  )
}
