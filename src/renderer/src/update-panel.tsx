import { type JSX, useEffect, useId, useRef, useState } from 'react'
import type {
  AppInfo,
  IpcError,
  IpcResult,
  UpdateChannel,
  UpdateFeed,
  UpdateStateResult,
} from '../../shared/ipc-contract'
import { isInstallSupported } from '../../shared/update-platform'
import { useFaceWait } from './face/useFaceWait'

type State = Extract<UpdateStateResult, { ok: true }>['data']
const bridgeError: IpcError = { code: 'INTERNAL', message: 'The main process did not respond.' }

export function UpdatePanel({
  dismissedUpdateVersion,
  onDismiss,
}: {
  dismissedUpdateVersion: string | null
  onDismiss: (version: string | null) => void
}): JSX.Element {
  const [version, setVersion] = useState<AppInfo | null>(null)
  const [channel, setChannel] = useState<UpdateChannel>('alpha')
  const [feed, setFeed] = useState<UpdateFeed | null>(null)
  const [state, setState] = useState<State>({ status: 'idle', version: null })
  const [error, setError] = useState<IpcError | null>(null)
  const [busy, setBusy] = useState(false)
  const waitLabel = useRef('Working')
  const wasBusy = useRef(false)
  if (busy && !wasBusy.current) {
    waitLabel.current =
      state.status === 'downloading'
        ? 'Downloading the update'
        : state.status === 'checking'
          ? 'Checking for updates'
          : 'Working'
  }
  wasBusy.current = busy
  useFaceWait(useId(), {
    active: busy,
    label: waitLabel.current,
    quiet: error !== null,
    mood: 'working',
  })

  useEffect(() => {
    let active = true
    const load = async () => {
      try {
        const [v, c, s, f] = await Promise.all([
          window.desk.getVersion(),
          window.desk.getUpdateChannel(),
          window.desk.getUpdateState(),
          window.desk.getUpdateFeed(),
        ])
        if (!active) return
        const failure = [v, c, s, f].find((result) => !result.ok)
        if (failure && !failure.ok) {
          setError(failure.error)
          return
        }
        if (v.ok) setVersion(v.data)
        if (c.ok) setChannel(c.data.channel)
        if (s.ok) setState(s.data)
        if (f.ok) setFeed(f.data)
      } catch {
        if (active) setError(bridgeError)
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [])

  const run = async <T,>(
    operation: () => Promise<IpcResult<T>>,
    success: (data: T) => void,
    restore?: () => void,
  ) => {
    setError(null)
    setBusy(true)
    try {
      const result = await operation()
      if (result.ok) success(result.data)
      else {
        restore?.()
        setError(result.error)
      }
    } catch {
      restore?.()
      setError(bridgeError)
    } finally {
      setBusy(false)
    }
  }
  const hidden = state.status === 'available' && state.version === dismissedUpdateVersion
  const displayState = error ? 'error' : feed && !feed.configured ? 'not-configured' : state.status
  const previousVersion = feed?.previousVersion ?? null
  const feedConfigured = feed?.configured ?? false
  const showCheck =
    state.status !== 'downloaded' && state.status !== 'downloading' && state.status !== 'checking'

  return (
    <section
      data-update-state={displayState}
      aria-label="Updates"
      className="max-w-[620px] rounded-[14px] border border-[#23252a] bg-[#16181c] px-6 py-[22px]"
    >
      <h2>Updates</h2>
      {version && <p>Version {version.version}</p>}
      <label>
        Update channel{' '}
        <select
          value={channel}
          disabled={busy || state.status === 'checking' || state.status === 'downloading'}
          onChange={(event) => {
            const next = event.target.value as UpdateChannel
            void run(
              () => window.desk.setUpdateChannel(next),
              (data) => {
                setChannel(data.channel)
                setState({ status: 'idle', version: null })
              },
            )
          }}
        >
          <option value="alpha">Alpha</option>
          <option value="stable">Stable</option>
        </select>
      </label>
      {feed?.configured ? (
        <p>Checks {feed.host} when you press Check</p>
      ) : feed ? (
        <p>Updates are not configured in this build</p>
      ) : null}
      {error && (
        <p role="alert" data-error-code={error.code}>
          {error.message}
        </p>
      )}
      {state.status === 'checking' && <p>Checking...</p>}
      {state.status === 'downloading' && <p>Downloading...</p>}
      {state.status === 'not-available' && <p>You are up to date.</p>}
      {state.status === 'available' && !hidden && (
        <div>
          <p>New version {state.version}</p>
          {state.releaseDate && (
            <p>
              Released <time dateTime={state.releaseDate}>{state.releaseDate}</time>
            </p>
          )}
          {state.releaseNotes && <p className="whitespace-pre-wrap">{state.releaseNotes}</p>}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              const available = state
              setState({ ...available, status: 'downloading' })
              void run(
                () => window.desk.downloadUpdate(),
                setState,
                () => setState(available),
              )
            }}
          >
            Download
          </button>{' '}
          <button type="button" disabled={busy} onClick={() => onDismiss(state.version)}>
            Not now
          </button>
        </div>
      )}
      {state.status === 'downloaded' && (
        <div>
          <p>Update {state.version} downloaded.</p>
          <p>This is an unsigned build; use caution when installing updates.</p>
          {!version || !isInstallSupported(version.platform) ? (
            <p>Installing updates is not supported on this build yet.</p>
          ) : null}
          <button
            type="button"
            disabled={busy || !version || !isInstallSupported(version.platform)}
            onClick={() => {
              void run(
                () => window.desk.installUpdate(),
                () => {},
              )
            }}
          >
            Install and restart
          </button>
        </div>
      )}
      {previousVersion && (
        <div>
          <p>Previous version {previousVersion} is available.</p>
          {version && !isInstallSupported(version.platform) ? (
            <p>Installing updates is not supported on this build yet.</p>
          ) : null}
          <button
            type="button"
            disabled={busy || !version || !isInstallSupported(version.platform) || !feedConfigured}
            onClick={() => {
              const previous = state
              void run(
                () => window.desk.rollbackUpdate(),
                setState,
                () => setState(previous),
              )
            }}
          >
            Roll back to {previousVersion}
          </button>
        </div>
      )}
      {showCheck && (
        <button
          type="button"
          disabled={busy || !feed?.configured}
          onClick={() => {
            const previous = state
            onDismiss(null)
            setState({ status: 'checking', version: null })
            void run(
              () => window.desk.checkForUpdate(),
              setState,
              () => setState(previous),
            )
          }}
        >
          Check for updates
        </button>
      )}
    </section>
  )
}
