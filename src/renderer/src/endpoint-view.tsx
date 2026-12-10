import { type JSX, useEffect, useId, useRef, useState } from 'react'
import { SETTING_HINTS } from './settings-meta'
import { HintTooltip } from './tooltip'

const PROVIDER_HINT = 'Pick a preset provider to fill its base URL, or choose Custom.'

interface ProviderOption {
  readonly id: string
  readonly name: string
  readonly baseUrl: string
  readonly keyLocation?: string
}

/**
 * The provider catalogue from #177. The base URLs are editable defaults, not a
 * promise that a hosted provider speaks the OpenAI-compatible protocol at that
 * exact path; the URL field below the select is the source of truth.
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
      {
        id: 'openai',
        name: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        keyLocation: 'OpenAI Platform → API keys → Create new secret key',
      },
      {
        id: 'anthropic-compat',
        name: 'Anthropic (compatibility)',
        baseUrl: 'https://api.anthropic.com/v1',
        keyLocation: 'Anthropic Console → Settings → API keys',
      },
      {
        id: 'openrouter',
        name: 'OpenRouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        keyLocation: 'OpenRouter → Settings → Keys',
      },
      {
        id: 'groq',
        name: 'Groq',
        baseUrl: 'https://api.groq.com/openai/v1',
        keyLocation: 'Groq Console → API Keys',
      },
      {
        id: 'together',
        name: 'Together',
        baseUrl: 'https://api.together.xyz/v1',
        keyLocation: 'Together AI → Settings → API Keys',
      },
      {
        id: 'gemini',
        name: 'Google Gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        keyLocation: 'Google AI Studio → Get API key',
      },
      {
        id: 'deepseek',
        name: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/v1',
        keyLocation: 'DeepSeek Platform → API keys',
      },
      {
        id: 'mistral',
        name: 'Mistral',
        baseUrl: 'https://api.mistral.ai/v1',
        keyLocation: 'Mistral Console → API keys',
      },
      {
        id: 'opencode',
        name: 'OpenCode Go',
        baseUrl: 'https://opencode.ai/zen/v1',
        keyLocation: 'OpenCode Console → Go',
      },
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
  'min-w-0 flex-1 rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] aria-invalid:border-[var(--bad)] disabled:cursor-not-allowed disabled:opacity-60'
const BUTTON =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-50'

/** The endpoint values that changed; an omitted key is left alone. */
export interface EndpointChange {
  readonly baseUrl?: string
  readonly model?: string
}

export interface EndpointRefusal {
  readonly field: 'base-url' | 'model'
  readonly message: string
}

/** What one Test connection attempt resolved to: no key or endpoint detail ever comes back. */
export type EndpointTestResult =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly code: string
      readonly message: string
      /** The control the main process attributed the failure to, when it could. */
      readonly field?: 'base-url' | 'model' | 'key'
    }

export interface EndpointViewProps {
  readonly baseUrl: string
  readonly model: string
  readonly disabled?: boolean
  /** Saves the change and resolves to a refusal for one field, or null. */
  readonly onSave: (change: EndpointChange) => Promise<EndpointRefusal | null>
  /** Sends one minimal request through the saved endpoint and key. */
  readonly onTest: () => Promise<EndpointTestResult>
  /** Why testing must wait, for example an unsaved key; null when it may run. */
  readonly testBlocked?: string | null
  /** Asks main to open the provider's console page; false when it refused. */
  readonly onOpenConsole: (providerId: string) => Promise<boolean>
}

/** HH:MM in the user's own time zone; the day is not repeated in a status line. */
const clockTime = (date: Date): string =>
  `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`

/**
 * The one endpoint control: pick a provider from #177's catalogue, then edit
 * the base URL and model it talks to. One Save writes every changed field, so
 * the connection reads as one thing. A refusal is shown beside the field that
 * caused it (with aria-invalid/aria-describedby) and scrolled into view, and
 * every field is disabled while the `endpoint_enabled` master switch is off.
 */
export function EndpointView({
  baseUrl,
  model,
  disabled = false,
  onSave,
  onTest,
  testBlocked = null,
  onOpenConsole,
}: EndpointViewProps): JSX.Element {
  const providerId = useId()
  const baseId = useId()
  const modelId = useId()
  const baseErrorId = useId()
  const modelErrorId = useId()
  const testResultId = useId()
  const testBlockedId = useId()
  const baseField = useRef<HTMLInputElement>(null)
  const modelField = useRef<HTMLInputElement>(null)
  const syncedBase = useRef(baseUrl)
  const syncedModel = useRef(model)
  const syncedBlock = useRef(testBlocked)
  const [baseDraft, setBaseDraft] = useState(baseUrl)
  const [modelDraft, setModelDraft] = useState(model)
  const [error, setError] = useState<{
    field: 'base-url' | 'model'
    message: string
  } | null>(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [testing, setTesting] = useState(false)
  const [consoleRefused, setConsoleRefused] = useState(false)
  const [testResult, setTestResult] = useState<
    | { readonly status: 'ok'; readonly at: Date }
    | {
        readonly status: 'error'
        readonly code: string
        readonly message: string
        readonly field?: 'base-url' | 'model' | 'key'
      }
    | null
  >(null)
  // Only adopt a value the parent actually changed, and only while the draft
  // is still pristine. A mount effect can run after the user has typed (React
  // defers passive effects), and an unconditional set would then wipe the
  // draft and disable Save; a blind ref guard would still wipe it when the
  // parent updates the prop mid-edit.
  useEffect(() => {
    const previous = syncedBase.current
    if (previous === baseUrl) return
    syncedBase.current = baseUrl
    setBaseDraft((draft) => (draft === previous ? baseUrl : draft))
    setTestResult(null)
  }, [baseUrl])
  useEffect(() => {
    const previous = syncedModel.current
    if (previous === model) return
    syncedModel.current = model
    setModelDraft((draft) => (draft === previous ? model : draft))
    setTestResult(null)
  }, [model])
  useEffect(() => {
    if (!error) return
    const field = error.field === 'base-url' ? baseField.current : modelField.current
    field?.scrollIntoView?.({ block: 'center' })
  }, [error])
  // A result belongs to the values it was measured against: a changed saved
  // endpoint or a newly typed key makes it stale.
  useEffect(() => {
    if (syncedBlock.current === testBlocked) return
    syncedBlock.current = testBlocked
    setTestResult(null)
  }, [testBlocked])

  const current = providerFor(baseDraft)
  const baseDirty = baseDraft !== baseUrl
  const modelDirty = modelDraft !== model
  const dirty = baseDirty || modelDirty
  // A test reads the saved connection, so it may not run against a draft: the
  // answer would describe the old values while the form shows the new ones.
  const testDisabled = disabled || saving || testing || dirty || testBlocked !== null
  // Only a field the main process named is marked; key and unclassified
  // failures render beside the form instead of blaming the base URL.
  const testField =
    testResult?.status === 'error' &&
    (testResult.field === 'base-url' || testResult.field === 'model')
      ? testResult.field
      : null

  const clearTest = (): void => setTestResult(null)

  const submit = async (): Promise<void> => {
    if (!dirty || disabled) return
    setSaving(true)
    setError(null)
    setSaved(false)
    clearTest()
    const change: EndpointChange = {
      ...(baseDirty ? { baseUrl: baseDraft } : {}),
      ...(modelDirty ? { model: modelDraft } : {}),
    }
    try {
      const refusal = await onSave(change)
      if (refusal) setError({ field: refusal.field, message: refusal.message })
      else setSaved(true)
    } finally {
      setSaving(false)
    }
  }

  const test = async (): Promise<void> => {
    if (testDisabled) return
    setTesting(true)
    setSaved(false)
    clearTest()
    try {
      const result = await onTest()
      setTestResult(
        result.ok
          ? { status: 'ok', at: new Date() }
          : {
              status: 'error',
              code: result.code,
              message: result.message,
              ...(result.field ? { field: result.field } : {}),
            },
      )
    } catch {
      setTestResult({
        status: 'error',
        code: 'INTERNAL',
        message: 'The main process did not respond. Try again.',
      })
    } finally {
      setTesting(false)
    }
  }

  // One notice, rendered in the field group it belongs to (or beside the form
  // when the main process could not name a field).
  const testNotice =
    testResult?.status === 'ok' ? (
      <p
        id={testResultId}
        role="status"
        data-test-result="ok"
        className="m-0 text-xs text-[var(--accent-text)]"
      >
        Connected, checked {clockTime(testResult.at)}.
      </p>
    ) : testResult?.status === 'error' ? (
      <p
        id={testResultId}
        role="alert"
        data-test-result="error"
        data-error-code={testResult.code}
        className="m-0 text-xs leading-relaxed text-[var(--bad)]"
      >
        {testResult.message}
      </p>
    ) : null

  return (
    <div className="flex flex-col gap-3" data-endpoint-control>
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1.5">
          <label htmlFor={providerId} className="text-sm">
            Provider
          </label>
          <HintTooltip label="Provider" hint={PROVIDER_HINT} />
        </div>
        <select
          id={providerId}
          value={current.id}
          disabled={disabled}
          className={FIELD}
          onChange={(event) => {
            const next = ENTRIES.find((entry) => entry.id === event.target.value)
            if (!next) return
            setError(null)
            setSaved(false)
            clearTest()
            // A refusal belongs to the provider it was requested for.
            setConsoleRefused(false)
            setBaseDraft(next.id === 'custom' ? '' : next.baseUrl)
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
              ? 'Enter the base URL it should call and get its API key from your endpoint dashboard or administrator.'
              : `It needs an API key${current.keyLocation ? ` from ${current.keyLocation}` : ''}.`}
          {!current.local && current.keyLocation ? (
            <span className="mt-1 block">
              <button
                type="button"
                className="cursor-pointer rounded-[var(--r-inner)] border-0 bg-transparent p-0 text-[var(--accent-text)] underline underline-offset-2 transition-colors duration-[var(--dur)] motion-reduce:transition-none hover:text-[var(--text)]"
                onClick={() => {
                  setConsoleRefused(false)
                  void onOpenConsole(current.id)
                    .then((opened) => setConsoleRefused(!opened))
                    .catch(() => setConsoleRefused(true))
                }}
              >
                Open {current.name} API keys
              </button>
            </span>
          ) : null}
          {consoleRefused ? (
            <span role="alert" className="mt-1 block text-[var(--bad)]">
              That provider page is not available, so nothing was opened.
            </span>
          ) : null}
        </p>
      </div>

      <div className="flex flex-col gap-1" data-endpoint-field="base-url">
        <div className="flex items-center gap-1.5">
          <label htmlFor={baseId} className="text-sm">
            Base URL
          </label>
          {SETTING_HINTS.llm_base ? (
            <HintTooltip label="Base URL" hint={SETTING_HINTS.llm_base} />
          ) : null}
        </div>
        <input
          ref={baseField}
          id={baseId}
          type="url"
          className={FIELD}
          placeholder="https://provider.example/v1"
          value={baseDraft}
          disabled={disabled}
          aria-invalid={error?.field === 'base-url' || testField === 'base-url' || undefined}
          aria-describedby={
            error?.field === 'base-url'
              ? baseErrorId
              : testField === 'base-url'
                ? testResultId
                : undefined
          }
          onChange={(event) => {
            setBaseDraft(event.target.value)
            setSaved(false)
            clearTest()
            if (error?.field === 'base-url') setError(null)
          }}
        />
        {error?.field === 'base-url' ? (
          <p
            id={baseErrorId}
            role="alert"
            data-endpoint-error="base-url"
            className="m-0 text-xs leading-relaxed text-[var(--bad)]"
          >
            {error.message}
          </p>
        ) : null}
        {testField === 'base-url' ? testNotice : null}
      </div>

      <div className="flex flex-col gap-1" data-endpoint-field="model">
        <div className="flex items-center gap-1.5">
          <label htmlFor={modelId} className="text-sm">
            Model
          </label>
          {SETTING_HINTS.llm_model ? (
            <HintTooltip label="Model" hint={SETTING_HINTS.llm_model} />
          ) : null}
        </div>
        <input
          ref={modelField}
          id={modelId}
          className={FIELD}
          placeholder="gpt-4o-mini"
          value={modelDraft}
          disabled={disabled}
          aria-invalid={error?.field === 'model' || testField === 'model' || undefined}
          aria-describedby={
            error?.field === 'model'
              ? modelErrorId
              : testField === 'model'
                ? testResultId
                : undefined
          }
          onChange={(event) => {
            setModelDraft(event.target.value)
            setSaved(false)
            clearTest()
            if (error?.field === 'model') setError(null)
          }}
        />
        {error?.field === 'model' ? (
          <p
            id={modelErrorId}
            role="alert"
            data-endpoint-error="model"
            className="m-0 text-xs leading-relaxed text-[var(--bad)]"
          >
            {error.message}
          </p>
        ) : null}
        {testField === 'model' ? testNotice : null}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={BUTTON}
          disabled={disabled || !dirty || saving}
          onClick={() => void submit()}
        >
          Save endpoint
        </button>
        <button
          type="button"
          className={BUTTON}
          // Kept focusable while the test runs so keyboard focus is not dropped
          // to the body; the guard in test() makes a second click a no-op.
          disabled={disabled || saving || dirty || testBlocked !== null}
          aria-busy={testing || undefined}
          aria-disabled={testing || undefined}
          aria-describedby={
            testBlocked !== null && !dirty
              ? testBlockedId
              : testResult !== null
                ? testResultId
                : undefined
          }
          onClick={() => void test()}
        >
          Test connection
        </button>
        {testing ? (
          <p role="status" className="m-0 text-xs leading-relaxed text-[var(--muted)]">
            Testing the connection… up to 30 seconds.
          </p>
        ) : null}
        {saved ? (
          <p className="m-0 text-xs text-[var(--accent-text)]" role="status">
            AI endpoint saved.
          </p>
        ) : dirty ? (
          <p className="m-0 text-xs text-[var(--muted)]" role="status">
            Unsaved changes.
          </p>
        ) : null}
      </div>

      {testBlocked !== null && !dirty ? (
        <p id={testBlockedId} className="m-0 text-xs leading-relaxed text-[var(--muted)]">
          {testBlocked}
        </p>
      ) : null}

      {testField === null ? testNotice : null}

      {disabled ? (
        <p className="m-0 text-xs leading-relaxed text-[var(--muted)]" data-setting-parent-off>
          Turn on AI calls (assistant and research) to use this.
        </p>
      ) : null}
    </div>
  )
}
