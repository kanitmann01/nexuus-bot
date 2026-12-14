import { type JSX, useCallback, useEffect, useState } from 'react'
import { BUTTON } from './control-styles'
import { subscribeInboxChanged } from './inbox-refresh'
import { notifyReadinessChanged, subscribeReadinessChanged } from './readiness-refresh'
import type { SettingsFocusTarget } from './settings-focus'

const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'

/**
 * What the strip knows, read from the channels that already exist: the arrival
 * marker (the first-run gate owns the modal), AI readiness, the combined work
 * view (whose `sample` flag is one answer for every surface) and mail state.
 * A step is done only from a real source: sample workbook and sample mail
 * never mark a step done.
 */
interface SetupState {
  readonly arrivalCompleted: boolean
  readonly aiDone: boolean
  readonly workbookDone: boolean
  readonly mailDone: boolean
  readonly sampleActive: boolean
}

const readSetup = async (): Promise<SetupState | null> => {
  try {
    const [arrival, ai, workView, mail] = await Promise.all([
      window.desk.getArrivalState(),
      window.desk.getAiReadiness(),
      window.desk.getWorkView(),
      window.desk.getMailState(),
    ])
    if (!arrival.ok || !ai.ok || !workView.ok || !mail.ok) return null
    const sampleActive = workView.data.sample === true
    const workbook = workView.data.sources.find((source) => source.id === 'workbook')
    const workbookDone =
      !sampleActive &&
      workbook !== undefined &&
      workbook.configured !== false &&
      workbook.status !== 'unavailable'
    const mailDone = !sampleActive && mail.data.status.state === 'watching'
    return {
      arrivalCompleted: arrival.data.completed,
      aiDone: ai.data.status === 'ready',
      workbookDone,
      mailDone,
      sampleActive,
    }
  } catch {
    return null
  }
}

interface SetupStep {
  readonly id: 'ai' | 'workbook' | 'mail'
  readonly label: string
  readonly done: boolean
  readonly action: string
}

/**
 * The Get started strip: three setup steps on the Desk, shown after the
 * first-run modal completes or skips and while setup is incomplete. "Not now"
 * hides it for this session only (state lives in App, nothing persists). Step
 * actions land on real existing surfaces only: the AI key field in Settings,
 * the workbook folder picker, and the Mail card's Connect flow. There is no
 * sign-in flow and no calendar setup step; the calendar file connects
 * separately in Settings.
 */
export function SetupStrip({
  dismissed,
  onDismiss,
  onOpenSettings,
}: {
  readonly dismissed: boolean
  readonly onDismiss: () => void
  readonly onOpenSettings: (focus: SettingsFocusTarget) => boolean
}): JSX.Element | null {
  const [state, setState] = useState<SetupState | null>(null)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const bump = (): void => setRevision((value) => value + 1)
    const unsubscribers = [subscribeReadinessChanged(bump), subscribeInboxChanged(bump)]
    if (typeof window.desk.onMailChanged === 'function') {
      unsubscribers.push(window.desk.onMailChanged(bump))
    }
    if (typeof window.desk.onSourcesChanged === 'function') {
      unsubscribers.push(window.desk.onSourcesChanged(bump))
    }
    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe()
    }
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: a signal bumps revision to re-read.
  useEffect(() => {
    let active = true
    void readSetup().then((next) => {
      if (active) setState(next)
    })
    return () => {
      active = false
    }
  }, [revision])

  const run = useCallback(
    async (action: () => Promise<string | null>): Promise<void> => {
      if (busy) return
      setBusy(true)
      setError(null)
      try {
        const problem = await action()
        if (problem !== null) setError(problem)
      } catch {
        setError('The main process did not respond.')
      } finally {
        setBusy(false)
        setRevision((value) => value + 1)
        notifyReadinessChanged()
      }
    },
    [busy],
  )

  const chooseWorkbookFolder = useCallback(
    () =>
      run(async () => {
        const picked = await window.desk.pickDataSource()
        if (!picked.ok) return picked.error.message
        if (picked.data.path === null) return null
        const stored = await window.desk.setDataSource(picked.data.path)
        if (!stored.ok) return stored.error.message
        // Choosing a real folder over the sample clears the sample, exactly as
        // the desk recovery does; the just-stored folder is never restored over.
        if (state?.sampleActive === true) {
          const cleared = await window.desk.clearSampleDesk()
          if (!cleared.ok) return cleared.error.message
        }
        return null
      }),
    [run, state?.sampleActive],
  )

  const trySample = useCallback(
    () =>
      run(async () => {
        const used = await window.desk.activateSampleDesk()
        return used.ok ? null : used.error.message
      }),
    [run],
  )

  const hideSample = useCallback(
    () =>
      run(async () => {
        const cleared = await window.desk.clearSampleDesk()
        return cleared.ok ? null : cleared.error.message
      }),
    [run],
  )

  if (dismissed || state === null || !state.arrivalCompleted) return null
  const allDone = state.aiDone && state.workbookDone && state.mailDone
  if (allDone && !state.sampleActive) return null

  const steps: readonly SetupStep[] = [
    { id: 'ai', label: 'AI', done: state.aiDone, action: 'Add AI key' },
    { id: 'workbook', label: 'Workbook', done: state.workbookDone, action: 'Choose folder' },
    {
      id: 'mail',
      label: 'Connect Outlook',
      done: state.mailDone,
      action: 'Connect Outlook',
    },
  ]
  const act = (id: SetupStep['id']): void => {
    if (id === 'ai') onOpenSettings('ai-key')
    else if (id === 'mail') onOpenSettings('mail')
    else void chooseWorkbookFolder()
  }
  // The sample offer belongs to a desk with no real workbook and no real mail.
  const showSampleOffer = !state.sampleActive && !state.workbookDone && !state.mailDone

  return (
    <section className={CARD} aria-label="Get started">
      <h2 className="mt-0 mb-2 text-base font-semibold">Get started</h2>
      {state.sampleActive ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="m-0 text-sm text-[var(--text-2)]">
            You are looking at sample data. Sample sources do not count as set up.
          </p>
          <button
            type="button"
            className={BUTTON}
            disabled={busy}
            onClick={() => void hideSample()}
          >
            {busy ? 'Clearing…' : 'Hide sample data'}
          </button>
        </div>
      ) : null}
      <ol className="mt-3 mb-0 flex flex-col gap-2 pl-0">
        {steps.map((step) => (
          <li key={step.id} className="flex flex-wrap items-center gap-3 text-sm">
            <span className="min-w-[130px] font-medium">
              {step.label}
              {step.done ? <span className="text-[var(--muted)]">: done</span> : null}
            </span>
            {step.done ? null : (
              <button type="button" className={BUTTON} disabled={busy} onClick={() => act(step.id)}>
                {step.action}
              </button>
            )}
          </li>
        ))}
      </ol>
      <p className="mt-3 mb-0 text-xs leading-relaxed text-[var(--muted)]">
        Connect Outlook uses the Mail flow in Settings. A calendar file connects separately in
        Settings.
      </p>
      {showSampleOffer ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" className={BUTTON} disabled={busy} onClick={() => void trySample()}>
            Try sample data
          </button>
          <span className="text-xs text-[var(--muted)]">
            Labelled sample workbook, calendar and mail. Nothing real is connected.
          </span>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 mb-0 text-sm text-[var(--bad)]">
          {error}
        </p>
      ) : null}
      {state.sampleActive ? null : (
        <div className="mt-3">
          <button type="button" className={BUTTON} onClick={onDismiss}>
            Not now
          </button>
        </div>
      )}
    </section>
  )
}
