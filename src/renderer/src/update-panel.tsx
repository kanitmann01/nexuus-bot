import { type JSX, useEffect, useId, useRef, useState } from 'react'
import type {
  AppInfo,
  IpcError,
  IpcResult,
  UpdateChannel,
  UpdateFeed,
  UpdateStateResult,
} from '../../shared/ipc-contract'
import { BUTTON, CARD, FIELD } from './control-styles'
import { useFaceWait } from './face/useFaceWait'
import { SETTING_HINTS } from './settings-meta'
import { HintTooltip } from './tooltip'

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
  const channelId = useId()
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
    restore?: () => void | Promise<void>,
  ) => {
    setError(null)
    setBusy(true)
    try {
      const result = await operation()
      if (result.ok) success(result.data)
      else {
        await restore?.()
        setError(result.error)
      }
    } catch {
      await restore?.()
      setError(bridgeError)
    } finally {
      setBusy(false)
    }
  }
  const hidden = state.status === 'available' && state.version === dismissedUpdateVersion
  const displayState = error ? 'error' : feed && !feed.configured ? 'not-configured' : state.status
  const previousVersion = feed?.previousVersion ?? null
  const feedConfigured = feed?.configured ?? false
  const canInstall = feed?.installSupported === true
  const showCheck =
    state.status !== 'downloaded' && state.status !== 'downloading' && state.status !== 'checking'

  return (
    <section
      data-update-state={displayState}
      aria-label="Updates"
      className={`${CARD} flex flex-col gap-3`}
    >
      <h2 className="m-0 text-base font-semibold">Updates</h2>
      {version && <p className="m-0 text-sm text-[var(--muted)]">Version {version.version}</p>}
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1.5">
          <label htmlFor={channelId} className="text-sm">
            Update channel
          </label>
          {SETTING_HINTS.update_channel ? (
            <HintTooltip label="Update channel" hint={SETTING_HINTS.update_channel} />
          ) : null}
        </div>
        <select
          id={channelId}
          className={FIELD}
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
      </div>
      {feed?.configured ? (
        <p className="m-0 text-sm text-[var(--muted)]">Checks {feed.host} when you press Check</p>
      ) : feed ? (
        <p className="m-0 text-sm text-[var(--muted)]">Updates are not configured in this build</p>
      ) : null}
      {error && (
        <p role="alert" data-error-code={error.code} className="m-0 text-sm text-[var(--bad)]">
          {error.message}
          {state.status === 'idle' &&
            (error.code === 'ROLLBACK_FAILED' || error.code === 'UPDATE_DOWNLOAD_FAILED') &&
            ' Use Check for updates to refresh the download offer.'}
        </p>
      )}
      {state.status === 'checking' && <p className="m-0 text-sm">Checking...</p>}
      {state.status === 'downloading' && <p className="m-0 text-sm">Downloading...</p>}
      {state.status === 'not-available' && <p className="m-0 text-sm">You are up to date.</p>}
      {state.status === 'available' && !hidden && (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-sm">New version {state.version}</p>
          {state.releaseDate && (
            <p className="m-0 text-sm text-[var(--muted)]">
              Released <time dateTime={state.releaseDate}>{state.releaseDate}</time>
            </p>
          )}
          {state.releaseNotes && (
            <p className="m-0 whitespace-pre-wrap text-sm">{state.releaseNotes}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={BUTTON}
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
            </button>
            <button
              type="button"
              className={BUTTON}
              disabled={busy}
              onClick={() => onDismiss(state.version)}
            >
              Not now
            </button>
          </div>
        </div>
      )}
      {state.status === 'downloaded' && (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-sm">Update {state.version} downloaded.</p>
          {canInstall ? (
            <>
              <p className="m-0 text-sm text-[var(--muted)]">
                This is an unsigned build; use caution when installing updates.
              </p>
              <button
                type="button"
                className={BUTTON}
                disabled={busy}
                onClick={() => {
                  void run(
                    () => window.desk.installUpdate(),
                    () => {},
                  )
                }}
              >
                Install and restart
              </button>
            </>
          ) : null}
        </div>
      )}
      {previousVersion && canInstall && (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-sm">Previous version {previousVersion} is available.</p>
          <button
            type="button"
            className={BUTTON}
            disabled={busy || !feedConfigured}
            onClick={() => {
              const previous = state
              void run(
                () => window.desk.rollbackUpdate(),
                setState,
                async () => {
                  if (previous.status !== 'available' && previous.status !== 'downloaded') return
                  // Discard the actionable snapshot until we hear whether the
                  // main process was able to preserve it.
                  setState({ status: 'idle', version: null })
                  try {
                    const result = await window.desk.getUpdateState()
                    if (result.ok) setState(result.data)
                  } catch {
                    // A fresh explicit check can recover from a missed state read.
                  }
                },
              )
            }}
          >
            Roll back to {previousVersion}
          </button>
        </div>
      )}
      {feed && !canInstall && (
        <p className="m-0 text-sm text-[var(--muted)]">
          This build cannot install or roll back updates from Settings.
        </p>
      )}
      {showCheck && (
        <button
          type="button"
          className={`${BUTTON} self-start`}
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
