import { type JSX, type ReactNode, useCallback, useEffect, useState } from 'react'
import type { AuthState, IpcError } from '../../shared/ipc-contract'
import { BUTTON } from './control-styles'
import { LoginView } from './login-view'

const BRIDGE_ERROR: IpcError = {
  code: 'INTERNAL',
  message: 'The main process did not respond. Try again.',
}

/**
 * Shows only the local login view until main confirms the profile is unlocked.
 * The desk itself is unmounted while locked, so its polling and in-memory
 * conversation state cannot survive a logout.
 */
export function AuthGate({
  children,
}: {
  children: (onLogout: () => Promise<IpcError | null>) => ReactNode
}): JSX.Element | null {
  const [auth, setAuth] = useState<AuthState | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<IpcError | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    void attempt
    let active = true
    setLoading(true)
    setError(null)
    void window.desk
      .getAuthState()
      .then((result) => {
        if (!active) return
        if (result.ok) setAuth(result.data)
        else setError(result.error)
      })
      .catch(() => {
        if (active) setError(BRIDGE_ERROR)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [attempt])

  const logout = useCallback(async (): Promise<IpcError | null> => {
    try {
      const result = await window.desk.logout()
      if (!result.ok) return result.error
      setAuth(result.data)
      return null
    } catch {
      return BRIDGE_ERROR
    }
  }, [])

  if (loading && !auth) {
    return (
      <main className="flex min-h-full items-center justify-center px-6">
        <p role="status" className="m-0 text-sm text-[var(--muted)]">
          Opening your desk…
        </p>
      </main>
    )
  }

  if (error && !auth) {
    return (
      <main className="flex min-h-full items-center justify-center px-6">
        <div className="flex max-w-[420px] flex-col items-start gap-3">
          <p role="alert" data-error-code={error.code} className="m-0 text-sm text-[var(--bad)]">
            {error.message}
          </p>
          <button type="button" className={BUTTON} onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </button>
        </div>
      </main>
    )
  }

  if (!auth) return null
  if (auth.state !== 'unlocked') {
    return <LoginView mode={auth.state} onUnlocked={setAuth} />
  }
  return <>{children(logout)}</>
}
