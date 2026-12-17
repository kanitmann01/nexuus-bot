import { type JSX, useCallback, useEffect, useRef, useState } from 'react'
import type { IpcError, MailStateViewIpc } from '../../shared/ipc-contract'
import type { SettingsFocusTarget } from './settings-focus'

const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'
const BUTTON =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--text)] transition-opacity motion-reduce:transition-none hover:opacity-80 disabled:cursor-default disabled:opacity-50'
const PRIMARY =
  'cursor-pointer rounded-[var(--r-field)] border border-transparent bg-[var(--accent)] px-3 py-1.5 text-sm font-semibold text-[var(--on-accent)] transition-opacity motion-reduce:transition-none hover:opacity-80 disabled:cursor-default disabled:opacity-50'
const FIELD =
  'w-full max-w-[320px] rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-60'

/** A stored self value counts as set only when an address survives normalization. */
const selfAddressSet = (raw: string): boolean => {
  const match = /<([^<>]+)>/.exec(raw)
  return (match ? (match[1] as string) : raw).trim().length > 0
}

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
  const [selfDraft, setSelfDraft] = useState('')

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

  const storedSelf = mail?.selfAddress ?? ''
  useEffect(() => {
    setSelfDraft(storedSelf)
  }, [storedSelf])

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
          : 'Power Automate is open in your browser; in My flows choose Import, then Import Package (Legacy), and pick the flow zip (both flows) from Downloads.'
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

  const saveSelfAddress = (): void => {
    void (async (): Promise<void> => {
      setBusy(true)
      setError(null)
      setNotice('')
      try {
        const saved = await window.desk.setSetting({
          key: 'mail_self_address',
          value: selfDraft,
        })
        if (!saved.ok) {
          setError(saved.error)
          return
        }
        setNotice('Your email address was saved.')
        // The outbound sighting behind the gate copy comes from the last
        // mail pass, which ran with the previous (often empty) self
        // address, so recheck the folder now that the address is stored
        // instead of showing the incoming-only wording until the next poll.
        if (typeof window.desk.pollMail === 'function') {
          const polled = await window.desk.pollMail()
          if (polled.ok) setMail(polled.data)
          else await load()
        } else {
          await load()
        }
      } catch {
        setError(bridgeError)
      } finally {
        setBusy(false)
      }
    })()
  }

  const status = mail?.status
  const folder = status?.folder ?? null
  const gateCopy =
    mail === null
      ? null
      : !selfAddressSet(mail.selfAddress)
        ? 'Waiting-on-you detection is off: add your own email address so Nexuus can tell incoming mail from mail you sent.'
        : !mail.observedOutbound
          ? 'The flow is saving only incoming mail, so Nexuus cannot tell whether you replied. Import the Sent Items flow into the same folder too (step 2 covers both flows).'
          : 'Waiting-on-you detection is on: a thread whose latest message is incoming for over 2 days gets one card.'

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
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() => void run(() => window.desk.pickMailFolder(), '')}
        >
          {folder === null ? 'Choose local mail folder' : 'Change folder'}
        </button>
        {folder !== null ? (
          <button
            type="button"
            className={BUTTON}
            disabled={busy}
            onClick={() => {
              void run(
                () => window.desk.setMailFolder({ path: null }),
                'Mail disconnected. Existing Inbox history is kept.',
              )
            }}
          >
            Disconnect mail
          </button>
        ) : null}
      </div>

      <p className="mt-3 mb-0 text-xs text-[var(--muted)]">
        Nexuus reads headers from exported mail files, not your mailbox directly. Disconnecting
        stops Nexuus from reading the folder; it does not turn off your Power Automate flows.
      </p>

      <ol className="mt-3 mb-0 list-decimal pl-5 text-xs leading-relaxed text-[var(--muted)]">
        <li>Download the flow zip (it carries both flows).</li>
        <li>
          Import both flows in Power Automate: My flows → Import → Import Package (Legacy) (the
          incoming-mail flow and the Sent Items flow; both write into the same folder).
        </li>
        <li>Sign in to Outlook and OneDrive when asked.</li>
        <li>Turn both flows on.</li>
      </ol>

      <div className="mt-4">
        <label htmlFor="mail-self-address" className="text-sm text-[var(--text-2)]">
          Your email address (for waiting-on-you cards)
        </label>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <input
            id="mail-self-address"
            className={FIELD}
            type="email"
            placeholder="you@example.com"
            value={selfDraft}
            disabled={busy}
            onChange={(event) => setSelfDraft(event.target.value)}
          />
          <button
            type="button"
            className={BUTTON}
            disabled={busy || selfDraft === storedSelf}
            onClick={saveSelfAddress}
          >
            Save address
          </button>
        </div>
        {gateCopy ? (
          <p className="mt-2 mb-0 text-xs leading-relaxed text-[var(--muted)]">{gateCopy}</p>
        ) : null}
      </div>

      <p className="mt-4 mb-0 text-xs leading-relaxed text-[var(--muted)]">
        The flow keeps a full copy of each message in OneDrive, and Nexuus reads only the headers.
      </p>

      {status ? (
        <div className="mt-4 border-t border-[var(--rule)] pt-4 text-sm leading-[1.6]">
          {status.state === 'unconfigured' ? (
            <p className="m-0 text-[var(--text-2)]">
              {mail?.disconnected
                ? 'Mail is disconnected. Choose a local mail folder to resume reading.'
                : 'Waiting for OneDrive. You can also choose a local mail folder.'}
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
