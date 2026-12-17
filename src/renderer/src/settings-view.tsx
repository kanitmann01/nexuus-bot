import { type JSX, type Ref, useCallback, useEffect, useId, useRef, useState } from 'react'
import { type LoopStatus, loopStatusSchema } from '../../shared/agent-loop'
import { type IpcError, type SettingEntry, settingEntrySchema } from '../../shared/ipc-contract'
import { settingDefinition } from '../../shared/settings'
import { BUTTON, CARD, FIELD } from './control-styles'
import { type EndpointTestResult, EndpointView } from './endpoint-view'
import { LocalProfileSettings } from './local-profile'
import { notifyReadinessChanged } from './readiness-refresh'
import type { SettingsFocusTarget } from './settings-focus'
import { SETTING_HINTS, SETTING_LABELS } from './settings-meta'
import { ThemePicker } from './theme-picker'
import { useIpcResult } from './use-ipc-result'

const labelFor = (key: string): string => SETTING_LABELS[key] ?? key

type SaveValue = (key: string, value: boolean | number | string) => Promise<void>
type SaveSecret = (entry: SettingEntry, value: string) => Promise<boolean>

const Hint = ({ setting }: { setting: string }): JSX.Element | null => {
  const hint = SETTING_HINTS[setting]
  return hint ? <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">{hint}</p> : null
}

function ToggleRow({
  entry,
  disabled,
  onSave,
  inputRef,
}: {
  entry: SettingEntry
  disabled: boolean
  onSave: SaveValue
  inputRef?: Ref<HTMLInputElement> | undefined
}): JSX.Element {
  const id = useId()
  const label = labelFor(entry.key)
  return (
    <div
      className="flex flex-col gap-1"
      data-setting-key={entry.key}
      data-setting-kind={entry.kind}
    >
      <div className="flex items-center gap-1.5">
        <label htmlFor={id} className="flex items-center gap-2 text-sm">
          <input
            ref={inputRef}
            id={id}
            type="checkbox"
            className="accent-[var(--accent)]"
            disabled={disabled}
            checked={entry.value === true}
            onChange={(event) => void onSave(entry.key, event.target.checked)}
          />
          {label}
        </label>
      </div>
      <Hint setting={entry.key} />
    </div>
  )
}

function ChoiceRow({
  entry,
  disabled,
  onSave,
}: {
  entry: SettingEntry
  disabled: boolean
  onSave: SaveValue
}): JSX.Element {
  const id = useId()
  const label = labelFor(entry.key)
  return (
    <div
      className="flex flex-col gap-1"
      data-setting-key={entry.key}
      data-setting-kind={entry.kind}
    >
      <label htmlFor={id} className="text-sm">
        {label}
      </label>
      <select
        id={id}
        className={`${FIELD} w-fit`}
        disabled={disabled}
        value={String(entry.value)}
        onChange={(event) => {
          const raw = event.target.value
          const numeric = Number(raw)
          void onSave(
            entry.key,
            Number.isFinite(numeric) && String(numeric) === raw ? numeric : raw,
          )
        }}
      >
        {(entry.options ?? []).map((option) => (
          <option key={String(option)} value={String(option)}>
            {String(option)}
          </option>
        ))}
      </select>
      <Hint setting={entry.key} />
    </div>
  )
}

function SecretRow({
  entry,
  disabled,
  onSaveSecret,
  onDraftChange,
  inputRef,
}: {
  entry: SettingEntry
  disabled: boolean
  onSaveSecret: SaveSecret
  onDraftChange?: (dirty: boolean) => void
  inputRef?: Ref<HTMLInputElement> | undefined
}): JSX.Element {
  const id = useId()
  const [draft, setDraft] = useState('')
  const secretName = settingDefinition(entry.key)?.secretName
  const label = labelFor(entry.key)
  return (
    <div
      className="flex flex-col gap-1"
      data-setting-key={entry.key}
      data-setting-kind={entry.kind}
    >
      <div className="flex items-center gap-1.5">
        <label htmlFor={id} className="text-sm">
          {label}{' '}
          <span className="text-xs text-[var(--muted)]">
            {entry.hasValue ? 'Saved' : 'Not saved'}
          </span>
        </label>
      </div>
      <div className="flex gap-2">
        <input
          ref={inputRef}
          id={id}
          type="password"
          autoComplete="off"
          className={`${FIELD} min-w-0 flex-1`}
          disabled={disabled}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value)
            onDraftChange?.(event.target.value.length > 0)
          }}
        />
        <button
          type="button"
          className={BUTTON}
          disabled={disabled || !draft || !secretName}
          onClick={() => {
            if (!secretName) return
            void onSaveSecret(entry, draft).then((saved) => {
              if (saved) {
                setDraft('')
                onDraftChange?.(false)
              }
            })
          }}
        >
          Save
        </button>
      </div>
      <Hint setting={entry.key} />
    </div>
  )
}

const formatPassTime = (ts: number): string => new Date(ts).toLocaleString()

/**
 * The supervised loop's card: its interval, a manual Run now, and the last
 * pass main remembers. Status refreshes when main pushes loop:changed
 * after a pass completes. A bridge without the loop surface (older test
 * doubles) simply shows the empty state.
 */
function AgentLoopCard({
  entry,
  disabled,
  onSave,
}: {
  entry: SettingEntry | undefined
  disabled: boolean
  onSave: SaveValue
}): JSX.Element {
  const [status, setStatus] = useState<LoopStatus | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [runningNow, setRunningNow] = useState(false)

  useEffect(() => {
    let active = true
    const load = async (): Promise<void> => {
      if (typeof window.desk.getLoopStatus !== 'function') return
      try {
        const result = await window.desk.getLoopStatus()
        if (!active || !result.ok) return
        const parsed = loopStatusSchema.safeParse(result.data)
        if (parsed.success) setStatus(parsed.data)
      } catch {
        // The empty state below stays honest when status cannot be read.
      }
    }
    void load()
    const unsubscribe =
      typeof window.desk.onLoopChanged === 'function'
        ? window.desk.onLoopChanged(() => void load())
        : undefined
    return () => {
      active = false
      unsubscribe?.()
    }
  }, [])

  const runNow = async (): Promise<void> => {
    if (typeof window.desk.runLoopNow !== 'function') return
    setRunningNow(true)
    setNotice(null)
    try {
      const result = await window.desk.runLoopNow()
      setNotice(
        result.ok
          ? result.data.started
            ? 'Agent pass started.'
            : 'A pass is already running.'
          : result.error.message,
      )
    } catch {
      setNotice('The main process did not respond.')
    } finally {
      setRunningNow(false)
    }
  }

  const running = status?.running ?? false
  return (
    <section className={CARD} aria-label="Agent">
      <h3 className="mt-0 mb-3 text-sm font-semibold">Agent</h3>
      <p className="m-0 mb-3 text-xs leading-relaxed text-[var(--muted)]">
        While the app is open, the agent loop refreshes your sources and files a brief card before
        meetings that need one. It makes no model calls.
      </p>
      <div className="flex flex-col gap-4">
        {entry ? <ChoiceRow entry={entry} disabled={disabled} onSave={onSave} /> : null}
        <div className="flex flex-col gap-1">
          <button
            type="button"
            className={`${BUTTON} w-fit`}
            disabled={disabled || running || runningNow}
            onClick={() => void runNow()}
          >
            Run now
          </button>
          {notice ? (
            <p role="status" className="m-0 text-xs text-[var(--accent-text)]">
              {notice}
            </p>
          ) : null}
        </div>
        {status === null ? (
          <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">No pass has run yet.</p>
        ) : (
          <div className="flex flex-col gap-1">
            <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
              {status.running
                ? `Running now${status.currentStep ? `: ${status.currentStep}` : ''}.`
                : `Last pass: ${status.lastRunTs === null ? 'never' : formatPassTime(status.lastRunTs)}. Next pass: ${status.nextRunTs === null ? 'off' : formatPassTime(status.nextRunTs)}.`}
            </p>
            {status.lastSteps.length === 0 ? (
              <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
                No pass has run yet.
              </p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                {status.lastSteps.map((step) => (
                  <li key={step.name} className="text-xs text-[var(--muted)]">
                    {step.name}: {step.ok ? 'ok' : 'failed'} {step.ms}ms
                    {step.note ? ` (${step.note})` : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

/**
 * The settings this build reads, with their effective value. The whole v0.1.2
 * surface is still stored and round-tripped by the main process, but showing 42
 * controls nothing reads would promise behaviour this build does not have, so
 * only `SETTINGS_IN_EFFECT` appears here. The endpoint is one control (provider
 * catalogue plus base URL and model) and its fields are disabled while the
 * `endpoint_enabled` master switch is off. The Updates panel owns
 * `update_channel`. Each save replaces the row from the main process's answer.
 * A caller that arrived here for a reason ("Add AI key") passes `focusTarget`,
 * and the matching control takes focus once the settings have loaded; ordinary
 * navigation passes nothing and focus stays where the user left it.
 */
export function SettingsView({
  focusTarget = null,
  onFocusTargetHandled,
  onLogout,
}: {
  focusTarget?: SettingsFocusTarget | null
  onFocusTargetHandled?: (() => void) | undefined
  onLogout?: (() => Promise<IpcError | null>) | undefined
} = {}): JSX.Element {
  const load = useCallback(() => window.desk.listSettings(), [])
  const loaded = useIpcResult(load)
  const keyField = useRef<HTMLInputElement>(null)
  const masterToggle = useRef<HTMLInputElement>(null)
  const [saved, setSaved] = useState<Readonly<Record<string, SettingEntry>>>({})
  const [saveError, setSaveError] = useState<IpcError | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [focusNotice, setFocusNotice] = useState<string | null>(null)
  const [keyDraft, setKeyDraft] = useState(false)
  const [exportNotice, setExportNotice] = useState<string | null>(null)
  const [exportError, setExportError] = useState<IpcError | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportAttempted, setExportAttempted] = useState(false)
  const [logoutError, setLogoutError] = useState<IpcError | null>(null)
  const [loggingOut, setLoggingOut] = useState(false)
  const exportingRef = useRef(false)

  useEffect(() => {
    if (loaded.status !== 'success' || focusTarget !== 'ai-key') return
    const key = keyField.current
    const target = key && !key.disabled ? key : masterToggle.current
    // The handoff is deliberate, so draw the ring even when it came from a mouse
    // click, and centre the target: the shell's main area keeps the Desk scroll
    // offset, which can otherwise leave the field flush against the top edge.
    target?.focus({ focusVisible: true })
    target?.scrollIntoView?.({ block: 'center' })
    setFocusNotice(target === key ? null : 'AI calls are off. Turn them on to add a key.')
    onFocusTargetHandled?.()
  }, [loaded.status, focusTarget, onFocusTargetHandled])

  const save = useCallback<SaveValue>(async (key, value) => {
    setSaveError(null)
    setNotice(null)
    setFocusNotice(null)
    try {
      const result = await window.desk.setSetting({ key, value })
      if (!result.ok) {
        setSaveError(result.error)
        return
      }
      setSaved((previous) => ({ ...previous, [result.data.key]: result.data }))
      setNotice(`${labelFor(key)} saved.`)
      notifyReadinessChanged()
    } catch {
      setSaveError({ code: 'INTERNAL', message: 'The main process did not respond.' })
    }
  }, [])

  /**
   * Saves the endpoint as one action and returns a human refusal for the
   * field that caused it; EndpointView shows it beside that field.
   */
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
      let wrote = false
      try {
        for (const [field, key, value] of writes) {
          const result = await window.desk.setSetting({ key, value })
          if (!result.ok) {
            // A later field can fail after an earlier one was stored; the pill
            // must still see the connection that did change.
            if (wrote) notifyReadinessChanged()
            return {
              field,
              message: result.error.message.includes('http(s) URL')
                ? 'Enter an http(s) URL, for example https://api.openai.com/v1.'
                : result.error.message,
            }
          }
          wrote = true
          setSaved((previous) => ({ ...previous, [result.data.key]: result.data }))
        }
        notifyReadinessChanged()
        return null
      } catch {
        // A rejected bridge call may have written before it failed.
        if (writes.length > 0) notifyReadinessChanged()
        return {
          field: writes[0]?.[0] ?? 'base-url',
          message: 'The main process did not respond. Try again.',
        }
      }
    },
    [],
  )

  const saveSecret = useCallback<SaveSecret>(async (entry, value) => {
    setSaveError(null)
    setNotice(null)
    const secretName = settingDefinition(entry.key)?.secretName
    if (!secretName) return false
    try {
      const result = await window.desk.setSecret(secretName, value)
      if (!result.ok) {
        setSaveError(result.error)
        return false
      }
      setSaved((previous) => ({ ...previous, [entry.key]: { ...entry, hasValue: true } }))
      setNotice(`${labelFor(entry.key)} saved.`)
      notifyReadinessChanged()
      return true
    } catch {
      setSaveError({ code: 'INTERNAL', message: 'The main process did not respond.' })
      return false
    }
  }, [])

  /**
   * One minimal, ledgered call through the saved endpoint and key. The prompt
   * carries no user data and the key never leaves the main process.
   */
  const testConnection = useCallback(async (): Promise<EndpointTestResult> => {
    try {
      const result = await window.desk.chatWithModel({ prompt: 'Reply with OK.' })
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

  /**
   * Writes the local onboarding log to a file the user chooses. Main owns the
   * save dialog and the write, so the message reports only what actually
   * happened: a cancel says nothing was written, a failure names the failure.
   */
  const exportOnboardingLog = useCallback(async (): Promise<void> => {
    if (exportingRef.current) return
    exportingRef.current = true
    setExporting(true)
    setExportAttempted(true)
    setExportNotice(null)
    setExportError(null)
    try {
      const result = await window.desk.exportOnboardingLog()
      if (!result.ok) {
        setExportError(result.error)
        return
      }
      setExportNotice(
        result.data.saved
          ? `Saved ${result.data.count} onboarding event${result.data.count === 1 ? '' : 's'} to ${result.data.path ?? 'the file you chose'}.`
          : 'Export cancelled. Nothing was written.',
      )
    } catch {
      setExportError({
        code: 'INTERNAL',
        message: 'The onboarding log could not be exported. Try again.',
      })
    } finally {
      exportingRef.current = false
      setExporting(false)
    }
  }, [])

  const logout = async (): Promise<void> => {
    if (!onLogout || loggingOut) return
    setLoggingOut(true)
    setLogoutError(null)
    try {
      const error = await onLogout()
      if (error) {
        setLogoutError(error)
        setLoggingOut(false)
      }
    } catch {
      setLogoutError({ code: 'INTERNAL', message: 'The main process did not respond. Try again.' })
      setLoggingOut(false)
    }
  }

  if (loaded.status === 'loading') return <p role="status">Loading settings…</p>
  if (loaded.status === 'error') return <p role="alert">{loaded.error.message}</p>

  // The bridge is typed, but the renderer still checks the shape it received
  // before reading it, the same contract-first rule the main handlers follow.
  const parsed = settingEntrySchema.array().safeParse(loaded.data)
  if (!parsed.success) {
    return <p role="alert">The settings answer was not valid.</p>
  }

  const entries = parsed.data.map((entry) => saved[entry.key] ?? entry)
  const read = (key: string): SettingEntry | undefined => entries.find((entry) => entry.key === key)
  const endpointEnabled = read('endpoint_enabled')
  const baseUrl = read('llm_base')
  const model = read('llm_model')
  const keyEntry = read('llm_key')
  const quietHours = read('quiet_hours')
  const dailyCap = read('daily_cap')
  const agentLoopMinutes = read('agent_loop_minutes')
  const memoryCapture = read('memory_capture')
  const memoryCaptureAssistant = read('memory_capture_assistant')
  const parentOff = endpointEnabled?.value === false

  return (
    <section aria-label="Settings" className="flex max-w-[620px] flex-col gap-4">
      <section className={CARD}>
        <h2 className="mt-0 mb-2 text-base font-semibold">Preferences</h2>
        <p className="leading-body m-0 text-sm text-[var(--text-2)]">
          The AI connection and update channel apply at once.
        </p>
        {notice ? (
          <p role="status" className="mt-3 mb-0 text-sm text-[var(--accent-text)]">
            {notice}
          </p>
        ) : null}
        {saveError ? (
          <p
            role="alert"
            data-error-code={saveError.code}
            className="mt-3 mb-0 text-sm text-[var(--bad)]"
          >
            {saveError.message}
          </p>
        ) : null}
      </section>

      <LocalProfileSettings />

      <section className={CARD} aria-label="Onboarding log export">
        <h3 className="mt-0 mb-3 text-sm font-semibold">Onboarding log</h3>
        <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
          The setup steps this app recorded stay in the local database. The JSON holds event names,
          steps, timestamps and short machine codes only - no prompt text, file paths or secrets.
          Save it and use it on a clean machine to check that first-run setup records the same
          steps. You choose where to save it.
        </p>
        <button
          type="button"
          className={`${BUTTON} mt-3`}
          aria-busy={exporting || undefined}
          onClick={() => void exportOnboardingLog()}
        >
          {exporting ? 'Exporting…' : 'Export onboarding log'}
        </button>
        {exportAttempted ? (
          <p
            role="status"
            className="mt-3 mb-0 min-w-0 text-sm break-words text-[var(--accent-text)] [overflow-wrap:anywhere]"
          >
            {exportNotice ?? ''}
          </p>
        ) : null}
        {exportError ? (
          <p
            role="alert"
            data-error-code={exportError.code}
            className="mt-3 mb-0 text-sm text-[var(--bad)]"
          >
            {exportError.message}
          </p>
        ) : null}
      </section>

      <section className={CARD} aria-label="Your AI">
        <h3 className="mt-0 mb-3 text-sm font-semibold">Your AI</h3>
        <div className="flex flex-col gap-4">
          {focusNotice ? (
            <p role="status" className="m-0 text-xs leading-relaxed text-[var(--muted)]">
              {focusNotice}
            </p>
          ) : null}
          {endpointEnabled ? (
            <ToggleRow
              entry={endpointEnabled}
              disabled={false}
              onSave={save}
              inputRef={masterToggle}
            />
          ) : null}
          <div className="ml-4 flex flex-col gap-4 border-l border-[var(--rule)] pl-3">
            {baseUrl && model ? (
              <EndpointView
                baseUrl={typeof baseUrl.value === 'string' ? baseUrl.value : ''}
                model={typeof model.value === 'string' ? model.value : ''}
                disabled={parentOff}
                onSave={saveEndpoint}
                onTest={testConnection}
                testBlocked={keyDraft ? 'Save the AI key before testing.' : null}
                onOpenConsole={openProviderConsole}
              />
            ) : null}
            {keyEntry ? (
              <SecretRow
                entry={keyEntry}
                disabled={parentOff}
                onSaveSecret={saveSecret}
                onDraftChange={setKeyDraft}
                inputRef={keyField}
              />
            ) : null}
          </div>
        </div>
      </section>

      <section className={CARD} aria-label="Inbox suggestions">
        <h3 className="mt-0 mb-3 text-sm font-semibold">Inbox suggestions</h3>
        <p className="m-0 mb-3 text-xs leading-relaxed text-[var(--muted)]">
          These settings budget the New marker on suggestion cards. They never hide a card: every
          suggestion still arrives in your inbox.
        </p>
        <div className="flex flex-col gap-4">
          {quietHours ? <ToggleRow entry={quietHours} disabled={false} onSave={save} /> : null}
          {dailyCap ? <ChoiceRow entry={dailyCap} disabled={false} onSave={save} /> : null}
        </div>
      </section>

      <AgentLoopCard entry={agentLoopMinutes} disabled={false} onSave={save} />

      <section className={CARD} aria-label="Memory">
        <h3 className="mt-0 mb-3 text-sm font-semibold">Memory</h3>
        <p className="m-0 mb-3 text-xs leading-relaxed text-[var(--muted)]">
          Durable things you tell the Assistant are proposed as cards in your inbox. Nothing is
          stored until you save a card, and you can correct or forget what is kept from the Memory
          page.
        </p>
        <div className="flex flex-col gap-4">
          {memoryCapture ? (
            <ToggleRow entry={memoryCapture} disabled={false} onSave={save} />
          ) : null}
          {memoryCaptureAssistant ? (
            <ToggleRow entry={memoryCaptureAssistant} disabled={false} onSave={save} />
          ) : null}
        </div>
      </section>

      <section className={CARD} aria-label="Appearance">
        <h3 className="mt-0 mb-3 text-sm font-semibold">Appearance</h3>
        <ThemePicker />
        <p className="mt-3 mb-0 text-xs leading-relaxed text-[var(--muted)]">
          The theme is kept on this device and applies to every page of the desk.
        </p>
      </section>

      {onLogout ? (
        <section className={CARD} aria-label="Local profile">
          <h3 className="mt-0 mb-3 text-sm font-semibold">Local profile</h3>
          <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
            Logging out locks the desk and stops background work until you enter your passphrase
            again. Your data stays on this machine.
          </p>
          <button
            type="button"
            className={`${BUTTON} mt-3`}
            disabled={loggingOut}
            onClick={() => void logout()}
          >
            {loggingOut ? 'Logging out…' : 'Log out'}
          </button>
          {logoutError ? (
            <p
              role="alert"
              data-error-code={logoutError.code}
              className="mt-3 mb-0 text-sm text-[var(--bad)]"
            >
              {logoutError.message}
            </p>
          ) : null}
        </section>
      ) : null}
    </section>
  )
}
