import { type JSX, useId, useState } from 'react'

const CATALOGUE = [
  {
    label: 'Hosted providers',
    local: false,
    options: [
      { id: 'openai', name: 'OpenAI' },
      { id: 'anthropic-compat', name: 'Anthropic (compatibility)' },
      { id: 'openrouter', name: 'OpenRouter' },
      { id: 'groq', name: 'Groq' },
      { id: 'together', name: 'Together' },
      { id: 'gemini', name: 'Google Gemini' },
      { id: 'deepseek', name: 'DeepSeek' },
      { id: 'mistral', name: 'Mistral' },
      { id: 'opencode', name: 'OpenCode Go' },
    ],
  },
  {
    label: 'Local servers, no key needed',
    local: true,
    options: [
      { id: 'ollama', name: 'Ollama' },
      { id: 'lmstudio', name: 'LM Studio' },
      { id: 'vllm', name: 'vLLM' },
    ],
  },
  { label: 'Custom', local: false, options: [{ id: 'custom', name: 'Custom' }] },
] as const

/** Identify a provider in the endpoint catalogue. */
export type EndpointId = (typeof CATALOGUE)[number]['options'][number]['id']

const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'

/** Let the desk select a provider; onSelect is the seam for later API key and base URL wiring. */
export function EndpointView({
  selected,
  onSelect,
}: {
  selected?: EndpointId
  onSelect?: (id: EndpointId) => void
}): JSX.Element {
  const [internalSelection, setInternalSelection] = useState<EndpointId>(CATALOGUE[0].options[0].id)
  const selection = selected ?? internalSelection
  const id = useId()
  const entries = CATALOGUE.flatMap((group) =>
    group.options.map((option) => ({ ...option, local: group.local })),
  )
  const current = entries.find((entry) => entry.id === selection) ?? {
    ...CATALOGUE[0].options[0],
    local: false,
  }

  return (
    <section className={CARD}>
      <h2 className="mt-0 mb-2 text-base font-semibold">Endpoint</h2>
      <p className="m-0 text-sm leading-[1.6] text-[var(--text-2)]">
        The desk talks to one provider at a time.
      </p>
      <label htmlFor={id} className="mt-4 mb-1 block text-sm font-semibold">
        Provider
      </label>
      <select
        id={id}
        value={selection}
        className="w-full rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]"
        onChange={(event) => {
          const next = entries.find((entry) => entry.id === event.target.value)
          if (!next) return
          if (selected === undefined) setInternalSelection(next.id)
          onSelect?.(next.id)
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
      <p aria-live="polite" className="mt-3 mb-0 text-sm leading-[1.6] text-[var(--text-2)]">
        {current.name} is selected.{' '}
        {current.local
          ? 'It runs on this machine and needs no key.'
          : 'It will need an API key when you connect it.'}
      </p>
    </section>
  )
}
