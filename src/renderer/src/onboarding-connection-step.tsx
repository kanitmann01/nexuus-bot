import { type JSX, useCallback, useId, useState } from 'react'
import { AI_KEY_SECRET_NAME } from '../../shared/first-run'
import { type SettingEntry, settingEntrySchema } from '../../shared/ipc-contract'
import { BUTTON } from './control-styles'
import { type EndpointTestResult, EndpointView } from './endpoint-view'
import { recordOnboardingEvent } from './onboarding-events'
import { FIELD_LABEL, PRIMARY } from './onboarding-styles'
import { useIpcResult } from './use-ipc-result'

export interface ConnectionStepProps {
  readonly onContinue: () => void
  readonly onBack: () => void
}

/**
 * Step two: the AI connection, reusing the endpoint control and the encrypted
 * secret channel. It is optional: Save writes the endpoint at once, and both
 * Continue and Set up later leave the desk reachable.
 */
export function ConnectionStep({ onContinue, onBack }: ConnectionStepProps): JSX.Element {
  const [attempt, setAttempt] = useState(0)
  const [key, setKey] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [keySaved, setKeySaved] = useState(false)
  const keyId = useId()
  const keyHintId = useId()
  const keyOptionalId = useId()

  const listSettings = useCallback(() => {
    // `attempt` is read on purpose: a retry must change the callback identity.
    void attempt
    return window.desk.listSettings()
  }, [attempt])
  const settings = useIpcResult(listSettings)

  const entries: SettingEntry[] =
    settings.status === 'success'
      ? (settingEntrySchema.array().safeParse(settings.data).data ?? [])
      : []
  const read = (name: string): SettingEntry | undefined => entries.find((e) => e.key === name)
  const baseUrl = read('llm_base')
  const model = read('llm_model')
  const master = read('endpoint_enabled')
  const disabled = master?.value === false
  const hasSavedKey = keySaved || read('llm_key')?.hasValue === true

  /**
   * One minimal, ledgered call through the saved endpoint and key. The prompt
   * carries no user data and the key never leaves the main process.
   */
  const testConnection = useCallback(async (): Promise<EndpointTestResult> => {
    try {
      const result = await window.desk.chatWithModel({ prompt: 'Reply with OK.' })
      recordOnboardingEvent(
        'connection_test_result',
        result.ok ? { result: 'ok' } : { result: 'failed', code: result.error.code },
      )
      return result.ok
        ? { ok: true }
        : {
            ok: false,
            code: result.error.code,
            message: result.error.message,
            ...(result.error.field ? { field: result.error.field } : {}),
          }
    } catch {
      return {
        ok: false,
        code: 'INTERNAL',
        message: 'The main process did not respond. Try again.',
      }
    }
  }, [])

  /**
   * Opens a provider's console page. The renderer sends only the catalogue id;
   * main owns the allow-listed URL and reports whether it opened.
   */
  const openProviderConsole = useCallback(async (providerId: string): Promise<boolean> => {
    try {
      const result = await window.desk.openProviderConsole({ providerId })
      return result.ok && result.data.opened
    } catch {
      return false
    }
  }, [])

  const saveEndpoint = useCallback(
    async (change: {
      baseUrl?: string
      model?: string
    }): Promise<{ field: 'base-url' | 'model'; message: string } | null> => {
      const writes: Array<['base-url' | 'model', string, string]> = [
        ...(change.baseUrl === undefined
          ? []
          : [['base-url', 'llm_base', change.baseUrl] as ['base-url', string, string]]),
        ...(change.model === undefined
          ? []
          : [['model', 'llm_model', change.model] as ['model', string, string]]),
      ]
      for (const [field, settingKey, value] of writes) {
        try {
          const result = await window.desk.setSetting({ key: settingKey, value })
          if (!result.ok) return { field, message: result.error.message }
        } catch {
          return { field, message: 'The main process did not respond. Try again.' }
        }
      }
      return null
    },
    [],
  )

  const next = async (skip: boolean, advance = true): Promise<void> => {
    if (saving) return
    setError(null)
    if (skip) {
      setKey('')
      onContinue()
      return
    }
    setSaving(true)
    try {
      const trimmed = key.trim()
      if (trimmed.length > 0) {
        const saved = await window.desk.setSecret(AI_KEY_SECRET_NAME, trimmed)
        if (!saved.ok) {
          setError(saved.error.message)
          return
        }
        setKey('')
        setKeySaved(true)
      }
      if (advance) onContinue()
    } catch {
      setError('The main process did not respond.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-base font-semibold">Your AI connection</h2>
        <p className="m-0 text-sm leading-relaxed text-[var(--text-2)]">
          Optional. This is a connection to your own AI provider, not a Nexuus sign-in.
        </p>
      </div>

      {settings.status === 'loading' ? (
        <p role="status" className="m-0 text-sm text-[var(--muted)]">
          Reading your connection…
        </p>
      ) : null}
      {settings.status === 'error' ? (
        <div className="flex flex-col items-start gap-2">
          <p
            role="alert"
            data-error-code={settings.error.code}
            className="m-0 text-sm text-[var(--bad)]"
          >
            {settings.error.message}
          </p>
          <button type="button" className={BUTTON} onClick={() => setAttempt((v) => v + 1)}>
            Try again
          </button>
        </div>
      ) : null}

      {settings.status === 'success' ? (
        <div className="flex flex-col gap-4">
          <EndpointView
            baseUrl={typeof baseUrl?.value === 'string' ? baseUrl.value : ''}
            model={typeof model?.value === 'string' ? model.value : ''}
            disabled={disabled}
            onSave={saveEndpoint}
            onTest={testConnection}
            testBlocked={
              key.trim()
                ? 'Save the AI key before testing.'
                : hasSavedKey
                  ? null
                  : 'Add an AI key before testing.'
            }
            onOpenConsole={openProviderConsole}
          />
          {disabled ? (
            <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
              AI calls are switched off in Settings. Turn them on to use this connection.
            </p>
          ) : null}
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor={keyId} className={FIELD_LABEL}>
                AI key
              </label>
              <span id={keyOptionalId} className="text-xs text-[var(--muted)]">
                Optional
              </span>
            </div>
            <input
              id={keyId}
              type="password"
              value={key}
              onChange={(event) => setKey(event.target.value)}
              placeholder="Paste your provider key"
              autoComplete="off"
              spellCheck={false}
              aria-describedby={`${keyOptionalId} ${keyHintId}`}
              className="w-full rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface)] px-3.5 py-2.5 text-sm text-[var(--text)] transition-colors motion-reduce:transition-none placeholder:text-[var(--muted)] focus:border-[var(--focus)]"
            />
            <p id={keyHintId} className="m-0 text-xs leading-relaxed text-[var(--muted)]">
              Saved encrypted in your local profile by this computer’s secure storage. If secure
              storage is locked or unavailable, set up AI later.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={BUTTON}
                disabled={saving || !key.trim()}
                onClick={() => void next(false, false)}
              >
                Save AI key
              </button>
              {hasSavedKey ? (
                <span role="status" className="text-xs text-[var(--muted)]">
                  AI key saved on this device.
                </span>
              ) : null}
            </div>
          </div>
          <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
            A connection test sends only a short test prompt to the saved endpoint. When you ask for
            help or request an AI summary, relevant details go to that provider. Automatic AI are an
            option in Settings.
          </p>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="m-0 text-sm text-[var(--bad)]">
          {error}
        </p>
      ) : null}

      <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-2 bg-[var(--surface)] pt-2">
        <button type="button" className={BUTTON} onClick={onBack}>
          Back
        </button>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={BUTTON} onClick={() => void next(true)}>
            Set up later
          </button>
          <button
            type="button"
            className={PRIMARY}
            disabled={saving || settings.status !== 'success'}
            onClick={() => void next(false)}
          >
            {saving ? 'Saving…' : 'Continue'}
          </button>
        </div>
      </div>
    </div>
  )
}
