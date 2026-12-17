import { type FormEvent, type JSX, useCallback, useId, useState } from 'react'
import { type LocalProfile, MAX_DESK_NAME } from '../../shared/local-profile'
import { BUTTON } from './control-styles'
import { FIELD_LABEL, PRIMARY } from './onboarding-styles'
import { useIpcResult } from './use-ipc-result'

const NAME_FIELD =
  'w-full rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface)] px-3.5 py-2.5 text-sm text-[var(--text)] placeholder:text-[var(--faint)]'

function ProfileForm({
  initial,
  setup,
  onSaved,
}: {
  readonly initial: LocalProfile
  readonly setup: boolean
  readonly onSaved?: (() => void) | undefined
}): JSX.Element {
  const [saved, setSaved] = useState(initial)
  const [name, setName] = useState(initial.name)
  const [backgroundAi, setBackgroundAi] = useState(initial.backgroundAi)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const field = useId()
  const hint = useId()
  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const result = await window.desk.saveLocalProfile({ name, backgroundAi })
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      setName(result.data.name)
      setBackgroundAi(result.data.backgroundAi)
      setSaved(result.data)
      setNotice('Local desk settings saved.')
      onSaved?.()
    } catch {
      setError('The local desk profile could not be saved. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
      <div className="flex flex-col gap-2">
        <label htmlFor={field} className={FIELD_LABEL}>
          Desk name
        </label>
        <input
          id={field}
          type="text"
          maxLength={MAX_DESK_NAME}
          value={name}
          disabled={saving}
          onChange={(event) => {
            setName(event.target.value)
            setNotice('')
          }}
          placeholder="My desk"
          autoComplete="off"
          aria-describedby={hint}
          className={NAME_FIELD}
        />
        <p id={hint} className="m-0 text-xs leading-relaxed text-[var(--muted)]">
          Optional. This name stays on this device and is not sent to an AI provider.
        </p>
      </div>
      {!setup ? (
        <div className="flex flex-col gap-1">
          <label className="flex items-baseline gap-2 text-sm">
            <input
              type="checkbox"
              checked={backgroundAi}
              disabled={saving}
              onChange={(event) => {
                setBackgroundAi(event.target.checked)
                setNotice('')
              }}
              aria-describedby={`${hint}-ai`}
            />
            Allow automatic AI
          </label>
          <p id={`${hint}-ai`} className="m-0 text-xs leading-relaxed text-[var(--muted)]">
            When on, Desk can send relevant work details to your configured provider for summaries
            and meeting prep. If memory capture is enabled, it can also use eligible Ask questions
            to suggest memories. When off, those suggestions stay local and you choose when to use
            AI.
          </p>
          {saved.backgroundAi !== backgroundAi ? (
            <p className="m-0 text-xs leading-relaxed text-[var(--text-2)]">
              Last confirmed setting: automatic AI {saved.backgroundAi ? 'on' : 'off'}.
            </p>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 text-sm text-[var(--bad)]">
          {error}
        </p>
      ) : null}
      {saving ? (
        <p role="status" className="m-0 text-sm">
          Saving local desk settings…
        </p>
      ) : notice && !setup ? (
        <p role="status" className="m-0 text-sm">
          {notice}
        </p>
      ) : null}
      <button
        type="submit"
        className={`${setup ? PRIMARY : BUTTON} ${setup ? 'self-end' : 'self-start'}`}
        disabled={saving || (!setup && name === saved.name && backgroundAi === saved.backgroundAi)}
      >
        {saving ? 'Saving…' : setup ? 'Continue on this device' : 'Save local desk'}
      </button>
    </form>
  )
}

function ProfileRead({
  setup,
  onSaved,
}: {
  readonly setup: boolean
  readonly onSaved?: (() => void) | undefined
}): JSX.Element {
  const [attempt, setAttempt] = useState(0)
  const getProfile = useCallback(() => {
    void attempt
    return window.desk.getLocalProfile()
  }, [attempt])
  const profile = useIpcResult(getProfile)
  if (profile.status === 'loading') return <p role="status">Opening the local profile…</p>
  if (profile.status === 'error') {
    return (
      <div className="flex flex-col items-start gap-2">
        <p role="alert" className="m-0 text-sm text-[var(--bad)]">
          {profile.error.message}
        </p>
        <button type="button" className={BUTTON} onClick={() => setAttempt((value) => value + 1)}>
          Try again
        </button>
      </div>
    )
  }
  return <ProfileForm initial={profile.data} setup={setup} onSaved={onSaved} />
}

export function LocalProfileStep({ onContinue }: { readonly onContinue: () => void }): JSX.Element {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-base font-semibold">Your local desk</h2>
        <p className="m-0 text-sm leading-relaxed text-[var(--text-2)]">
          This desk belongs to the account you use on this computer. Nexuus doesn’t create an online
          account or ask for another password.
        </p>
      </div>
      <div className="rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface-2)] p-3">
        <p className="m-0 text-sm leading-relaxed text-[var(--text-2)]">
          You can open the desk offline. AI, mail and calendar are optional. Automatic AI starts off
          on new desks.
        </p>
      </div>
      <ProfileRead setup onSaved={onContinue} />
    </div>
  )
}

export function LocalProfileSettings(): JSX.Element | null {
  if (typeof window.desk.getLocalProfile !== 'function') return null
  return (
    <section
      aria-label="Local desk"
      className="flex flex-col gap-3 rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-5 py-4"
    >
      <h3 className="m-0 text-sm font-semibold">Local desk</h3>
      <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
        Stored in your computer account’s app data. This is not a separate sign-in or lock.
      </p>
      <ProfileRead setup={false} />
    </section>
  )
}
