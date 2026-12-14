import { type JSX, useCallback, useEffect, useRef, useState } from 'react'
import type { IpcError, MailStateViewIpc } from '../../shared/ipc-contract'
import type { SettingsFocusTarget } from './settings-focus'

const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'
const BUTTON =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--text)] transition-opacity motion-reduce:transition-none hover:opacity-80 disabled:cursor-default disabled:opacity-50'
const PRIMARY =
  'cursor-pointer rounded-[var(--r-field)] border border-transparent bg-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--on-accent)] transition-opacity motion-reduce:transition-none hover:opacity-80 disabled:cursor-default disabled:opacity-50'

const bridgeError: IpcError = { code: 'INTERNAL', message: 'The main process did not respond.' }

const when = (at: number | null): string =>
  at === null ? 'not yet' : new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(at)

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`

/** The Mail card's setup actions and the status of the folder watch. */
export function MailSettings({
  focusTarget = null,
  onFocusTargetHandled,
}: {
  focusTarget?: SettingsFocusTarget | null
  onFocusTargetHandled?: (() => void) | undefined
} = {}): JSX.Element {
  const [mail, setMail] = useState<MailStateViewIpc | null>(null)
  const [error, setError] = useState<IpcError | null>(null)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const connectButton = useRef<HTMLButtonElement>(null)

  // A caller that arrived for Outlook (the setup strip) lands on Connect, the
  // one action that starts the existing Power Automate mail flow. The handoff
  // is deliberate, so draw the ring even from a mouse click.
  useEffect(() => {
    if (focusTarget !== 'mail') return
    const target = connectButton.current
    target?.focus({ focusVisible: true })
    target?.scrollIntoView?.({ block: 'center' })
    onFocusTargetHandled?.()
  }, [focusTarget, onFocusTargetHandled])

  const load = useCallback(async (): Promise<void> => {
    try {
      const result = await window.desk.getMailState()
      if (result.ok) setMail(result.data)
      else setError(result.error)
    } catch {
      setError(bridgeError)
    }
  }, [])

  useEffect(() => {
    void load()
    const unsubscribe =
      typeof window.desk.onMailChanged === 'function'
        ? window.desk.onMailChanged(() => {
            void load()
          })
        : () => {}
    return unsubscribe
  }, [load])

  const run = async (
    operation: () => Promise<{ ok: true; data: unknown } | { ok: false; error: IpcError }>,
    success: string,
  ): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice('')
    try {
      const result = await operation()
      if (!result.ok) {
        setError(result.error)
        return
      }
      setNotice(success)
      await load()
    } catch {
      setError(bridgeError)
    } finally {
      setBusy(false)
    }
  }

  const connect = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice('')
    try {
      const result = await window.desk.connectMail()
      if (!result.ok) {
        setError(result.error)
        return
      }
      const { opened, packagePath } = result.data
      const packageLine =
        packagePath === null
          ? 'The flow package could not be written to Downloads.'
          : 'The flow package was written to Downloads and its folder was opened.'
      const hasTemplate = (mail?.templateUrl ?? '') !== ''
      const browserLine = opened
        ? hasTemplate
          ? 'Power Automate is open on the template.'
          : 'Power Automate is open in your browser; in My flows choose Import, then Import Package, and pick the flow package from Downloads.'
        : 'Power Automate could not be opened in your browser.'
      if (opened && (hasTemplate || packagePath !== null)) {
        setNotice(hasTemplate ? browserLine : `${packageLine} ${browserLine}`)
      } else {
        setError({
          code: 'INTERNAL',
          message: `${packageLine} ${browserLine} Try Connect again, or open make.powerautomate.com yourself.`,
        })
      }
      await load()
    } catch {
      setError({
        code: 'INTERNAL',
        message:
          'Power Automate could not be opened. Try Connect again, or open make.powerautomate.com yourself.',
      })
    } finally {
      setBusy(false)
    }
  }

  const downloadFlow = (): Promise<void> =>
    run(async () => {
      const result = await window.desk.downloadMailFlow()
      if (!result.ok) return result
      if (!result.data.saved) {
        return {
          ok: false,
          error: { code: 'INTERNAL', message: 'The flow package could not be saved to Downloads.' },
        }
      }
      return result
    }, 'The flow package was saved to Downloads.')

  const status = mail?.status
  const folder = status?.folder ?? null

  return (
    <section className={CARD} aria-label="Mail">
      <h2 className="mt-0 mb-2 text-base font-semibold">Mail</h2>

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          ref={connectButton}
          className={PRIMARY}
          disabled={busy}
          onClick={() => {
            void connect()
          }}
        >
          Connect
        </button>
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() => {
            void downloadFlow()
          }}
        >
          Download flow
        </button>
        {folder !== null || status?.state === 'error' ? (
          <button
            type="button"
            className={BUTTON}
            disabled={busy}
            onClick={() => {
              void run(() => window.desk.pickMailFolder(), 'Mail settings updated.')
            }}
          >
            Change folder
          </button>
        ) : null}
      </div>

      <ol className="mt-3 mb-0 list-decimal pl-5 text-xs leading-relaxed text-[var(--muted)]">
        <li>Download the flow.</li>
        <li>Import it in Power Automate: My flows → Import → Import Package.</li>
        <li>Sign in to Outlook and OneDrive when asked.</li>
        <li>Turn the flow on.</li>
      </ol>

      <p className="mt-4 mb-0 text-xs leading-relaxed text-[var(--muted)]">
        The flow keeps a full copy of each message in OneDrive, and Nexuus reads only the headers.
      </p>

      {status ? (
        <div className="mt-4 border-t border-[var(--rule)] pt-4 text-sm leading-[1.6]">
          {status.state === 'unconfigured' ? (
            <p className="m-0 text-[var(--text-2)]">
              Waiting for OneDrive. Nexuus will start reading as soon as the folder is there.
            </p>
          ) : status.state === 'error' ? (
            <p role="alert" className="m-0 text-[var(--bad)]">
              {status.lastError}
            </p>
          ) : (
            <p role="status" className="m-0 text-[var(--text-2)]">
              Watching <span className="break-all text-[var(--text)]">{status.folder}</span> -{' '}
              {plural(status.messages, 'message')} read, {plural(status.filed, 'item')} added to
              your Inbox, checked at {when(status.checkedAt)}.
              {status.unparsed > 0 ? ` ${plural(status.unparsed, 'file')} could not be read.` : ''}
            </p>
          )}
        </div>
      ) : null}

      {error ? (
        <p
          role="alert"
          data-error-code={error.code}
          className="mt-3 mb-0 text-sm text-[var(--bad)]"
        >
          {error.message}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="mt-3 mb-0 text-sm text-[var(--text-2)]">
          {notice}
        </p>
      ) : null}
    </section>
  )
}
