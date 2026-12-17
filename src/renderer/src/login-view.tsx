import { type FormEvent, type JSX, useEffect, useId, useRef, useState } from 'react'
import type { AuthState } from '../../shared/ipc-contract'
import { BUTTON, FIELD } from './control-styles'

export function LoginView({
  mode,
  onUnlocked,
}: {
  mode: Exclude<AuthState['state'], 'unlocked'>
  onUnlocked: (state: AuthState) => void
}): JSX.Element {
  const setup = mode === 'setup-required'
  const [passphrase, setPassphrase] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const passRef = useRef<HTMLInputElement>(null)
  const headingId = useId()
  const passId = useId()
  const confirmId = useId()

  useEffect(() => {
    passRef.current?.focus()
  }, [])

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (busy) return
    setError(null)
    if (setup && passphrase.length < 8) {
      setError('Use at least 8 characters for your passphrase.')
      return
    }
    if (setup && passphrase !== confirm) {
      setError('The passphrases do not match.')
      return
    }
    setBusy(true)
    try {
      const result = setup
        ? await window.desk.setupProfile({ passphrase })
        : await window.desk.login({ passphrase })
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      setPassphrase('')
      setConfirm('')
      onUnlocked(result.data)
    } catch {
      setError('The main process did not respond. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="flex min-h-full items-center justify-center px-6 py-10">
      <section
        aria-labelledby={headingId}
        className="flex w-full max-w-[420px] flex-col gap-4 rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]"
      >
        <div>
          <h1 id={headingId} className="m-0 text-xl font-semibold">
            {setup ? 'Create your local profile' : 'Unlock your desk'}
          </h1>
          <p className="mt-2 mb-0 text-sm leading-relaxed text-[var(--text-2)]">
            {setup
              ? 'This profile stays on this machine. Nexuus Bot has no cloud account.'
              : 'Enter your passphrase to continue. Nexuus Bot has no cloud account.'}
          </p>
        </div>
        <form className="flex flex-col gap-3" noValidate onSubmit={(event) => void submit(event)}>
          <div className="flex flex-col gap-1">
            <label htmlFor={passId} className="text-sm">
              Passphrase
            </label>
            <input
              ref={passRef}
              id={passId}
              type="password"
              autoComplete={setup ? 'new-password' : 'current-password'}
              className={FIELD}
              value={passphrase}
              disabled={busy}
              aria-invalid={error ? true : undefined}
              onChange={(event) => setPassphrase(event.target.value)}
            />
          </div>
          {setup ? (
            <div className="flex flex-col gap-1">
              <label htmlFor={confirmId} className="text-sm">
                Confirm passphrase
              </label>
              <input
                id={confirmId}
                type="password"
                autoComplete="new-password"
                className={FIELD}
                value={confirm}
                disabled={busy}
                aria-invalid={error ? true : undefined}
                onChange={(event) => setConfirm(event.target.value)}
              />
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="m-0 text-sm text-[var(--bad)]">
              {error}
            </p>
          ) : null}
          <button type="submit" className={`${BUTTON} w-full`} disabled={busy || !passphrase}>
            {busy ? 'Working…' : setup ? 'Create profile and open desk' : 'Unlock desk'}
          </button>
        </form>
        <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
          {setup
            ? 'Use at least 8 characters. There is no passphrase recovery, because there is no server.'
            : 'There is no passphrase recovery. This lock protects the app; it does not encrypt files on this computer.'}
        </p>
      </section>
    </main>
  )
}
