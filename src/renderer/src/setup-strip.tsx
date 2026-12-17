import { type JSX, useCallback, useEffect, useRef, useState } from 'react'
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
  readonly workbookPaused: boolean
  readonly mailDone: boolean
  readonly sampleActive: boolean
  /** A real workbook is behind the work-view workbook source. */
  readonly workbookPresent: boolean
  /** A real calendar file is connected. */
  readonly calendarConnected: boolean
  /** The mail watch state as reported, kept apart from the done flag. */
  readonly mailState: string
  /**
   * Workbook state is known: the work view read succeeded this round, or a
   * previous known value carries forward. False only when no successful
   * work view read has happened yet.
   */
  readonly workbookKnown: boolean
  /** Mail state is known, on the same terms as `workbookKnown`. */
  readonly mailKnown: boolean
}

/**
 * Reads each source independently. A failed read (a rejection or a not-ok
 * result) keeps the last good value for that step instead of hiding the whole
 * strip on one transient failure. Each bridge call runs inside a thunk so a
 * missing or synchronously throwing method becomes a rejection that
 * allSettled captures, never a synchronous escape. Until the arrival read
 * itself succeeds there is nothing known to gate visibility on, so the strip
 * stays hidden and this returns null; other steps default to not done.
 */
const readSetup = async (previous: SetupState | null): Promise<SetupState | null> => {
  const [arrival, ai, workView, mail] = await Promise.allSettled([
    Promise.resolve().then(() => window.desk.getArrivalState()),
    Promise.resolve().then(() => window.desk.getAiReadiness()),
    Promise.resolve().then(() => window.desk.getWorkView()),
    Promise.resolve().then(() => window.desk.getMailState()),
  ])
  const ok = <T,>(
    settled: PromiseSettledResult<{ ok: true; data: T } | { ok: false; error: unknown }>,
  ): T | null => (settled.status === 'fulfilled' && settled.value.ok ? settled.value.data : null)
  const arrivalData = ok(arrival)
  const aiData = ok(ai)
  const workViewData = ok(workView)
  const mailData = ok(mail)
  if (previous === null && arrivalData === null) {
    return null
  }
  const sampleActive =
    workViewData === null ? (previous?.sampleActive ?? false) : workViewData.sample === true
  const workbook = workViewData?.sources.find((source) => source.id === 'workbook')
  const calendar = workViewData?.sources.find((source) => source.id === 'calendar')
  const workbookDone =
    workViewData === null
      ? (previous?.workbookDone ?? false)
      : !sampleActive &&
        workbook !== undefined &&
        workbook.configured !== false &&
        workbook.status !== 'unavailable' &&
        workbook.status !== 'paused'
  const mailState =
    mailData === null ? (previous?.mailState ?? 'unconfigured') : mailData.status.state
  return {
    arrivalCompleted: arrivalData?.completed ?? previous?.arrivalCompleted ?? false,
    aiDone: aiData === null ? (previous?.aiDone ?? false) : aiData.status === 'ready',
    workbookDone,
    workbookPaused:
      workViewData === null ? (previous?.workbookPaused ?? false) : workbook?.status === 'paused',
    mailDone:
      mailData === null
        ? !sampleActive && (previous?.mailDone ?? false)
        : !sampleActive && mailData.status.state === 'watching',
    sampleActive,
    workbookPresent:
      workViewData === null
        ? (previous?.workbookPresent ?? false)
        : !sampleActive && workbook !== undefined && workbook.configured !== false,
    calendarConnected:
      workViewData === null
        ? (previous?.calendarConnected ?? false)
        : !sampleActive &&
          calendar !== undefined &&
          (calendar.configured === true ||
            (calendar.configured !== false && calendar.status !== 'unavailable')),
    mailState,
    workbookKnown: workViewData !== null || (previous?.workbookKnown ?? false),
    mailKnown: mailData !== null || (previous?.mailKnown ?? false),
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
  const lastGoodState = useRef<SetupState | null>(null)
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
    void readSetup(lastGoodState.current)
      .then((next) => {
        if (!active) return
        if (next !== null) lastGoodState.current = next
        setState(next)
      })
      .catch(() => {
        // Keep the last good state (or stay hidden); a failed read must never
        // surface as an unhandled rejection.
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

  // Clearing the sample deletes its mail folder setting, but the mail watch
  // caches its last status until its next poll. Poll before the strip
  // re-reads, so a stale sample `watching` status never reads as a real
  // connected mail folder. The clear itself is idempotent (it reports
  // cleared:false when no sample is active), so it runs unconditionally.
  const clearSampleAndPollMail = useCallback(async (): Promise<string | null> => {
    const cleared = await window.desk.clearSampleDesk()
    if (!cleared.ok) return cleared.error.message
    // A poll failure after a successful clear is not the action failing: the
    // clear succeeded. The re-read and the main-process onCleared hook carry
    // the refresh, so the poll result is deliberately not reported here.
    // Double-failure assumption: if this renderer poll and the main-process
    // onCleared poll both fail, a stale sample `watching` status can remain
    // until the next scheduled poll. That residual is acceptable.
    if (typeof window.desk.pollMail === 'function') {
      try {
        await window.desk.pollMail()
      } catch {
        // Ignored for the action result, see above.
      }
    }
    return null
  }, [])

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
        // Unconditional: the last read state can be stale (the sample may have
        // been activated outside this strip), and clearing when inactive is a
        // reported no-op.
        return clearSampleAndPollMail()
      }),
    [run, clearSampleAndPollMail],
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
    () => run(async () => clearSampleAndPollMail()),
    [run, clearSampleAndPollMail],
  )

  if (dismissed || state === null || !state.arrivalCompleted) return null
  const allDone = state.aiDone && state.workbookDone && state.mailDone
  if (allDone && !state.sampleActive) return null

  const steps: readonly SetupStep[] = [
    { id: 'ai', label: 'AI', done: state.aiDone, action: 'Add AI key' },
    {
      id: 'workbook',
      label: state.workbookPaused ? 'Workbook: paused' : 'Workbook',
      done: state.workbookDone,
      action: state.workbookPaused ? 'Workbook settings' : 'Choose folder',
    },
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
    else if (state.workbookPaused) onOpenSettings('workbook')
    else void chooseWorkbookFolder()
  }
  // The sample offer belongs to a desk with no real workbook present and mail
  // not configured at all. The mail watch state decides, not the done flag: a
  // real mail folder in `error` is not done, but the sample must not be
  // offered over it, because the mail wiring guard would refuse to overwrite
  // the real folder and the sample would only partly apply. Both sources must
  // also be known: a failed first read defaults to absent-state values, and
  // the offer (and its "nothing real is connected" copy) must not claim that
  // state until a successful read confirms it. A later revision-triggered
  // re-read sets the known flags and can reveal the offer.
  const showSampleOffer =
    !state.sampleActive &&
    !state.workbookPaused &&
    !state.workbookPresent &&
    state.mailState === 'unconfigured' &&
    state.workbookKnown &&
    state.mailKnown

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
            {state.calendarConnected
              ? 'Labelled sample workbook and mail. Your connected calendar stays connected.'
              : 'Labelled sample workbook, calendar and mail. Nothing real is connected.'}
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
