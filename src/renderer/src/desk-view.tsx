import { type JSX, useCallback, useEffect, useId, useRef, useState } from 'react'
import type { Brief, BriefDigest, BriefNarrativeCause } from '../../shared/brief'
import { DESK_HEALTH_RETRY_MS, type DeskHealth, deriveDeskHealth } from '../../shared/desk-health'
import type { IpcError } from '../../shared/ipc-contract'
import { isMailThreadItemId } from '../../shared/mail'
import { CommitmentCard } from './commitment-card'
import { BUTTON } from './control-styles'
import { DeskDataRecovery } from './desk-data-recovery'
import { useFaceWait } from './face/useFaceWait'
import { SourceFreshnessPanel } from './freshness-panel'
import { subscribeInboxChanged } from './inbox-refresh'
import { recordOnboardingEvent } from './onboarding-events'
import { notifyReadinessChanged, subscribeReadinessChanged } from './readiness-refresh'
import { type InboxTarget, type MeetingTarget, SOURCE_LINK } from './source-target'

type State =
  | { status: 'loading' }
  | { status: 'error'; error: IpcError }
  | {
      status: 'success'
      data: Brief
      narrativePending?: boolean
      sampleFocusOrigin?: HTMLButtonElement | undefined
      /** The read time of the brief a Retry produced, for the acknowledgement line. */
      lookedAgainAt?: number | undefined
      /** The narrative request itself failed, rather than the model declining to run. */
      narrativeUnreachable?: boolean
    }

type SettledBrief = Exclude<State, { status: 'loading' }>

interface DeskSnapshot {
  readonly state: State
  readonly health: DeskHealth
}

type BriefRequest =
  | { readonly mode: 'open' | 'retry' | 'summary' }
  | { readonly mode: 'quiet'; readonly sampleFocusOrigin?: HTMLButtonElement }
  | { readonly mode: 'reconcile'; readonly before: Extract<DeskHealth, { status: 'blocked' }> }

interface BriefRead {
  readonly request: BriefRequest
  pending: boolean
}

const formatMoney = (cents: string): string => {
  const negative = cents.startsWith('-')
  const digits = (negative ? cents.slice(1) : cents).replace(/^0+(?=\d)/, '').padStart(3, '0')
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}${whole}.${digits.slice(-2)}`
}

const workbookState = (workbook: Brief['workbook']): string => {
  if (workbook.status === 'missing')
    return workbook.hadBaseline ? 'missing-baseline' : 'first-look-missing'
  if (workbook.status !== 'ok') return workbook.status
  const empty = workbook.counts.added + workbook.counts.changed + workbook.counts.removed === 0
  return `ok-${empty ? 'empty' : 'changes'}-${workbook.windowCovered ? 'covered' : 'uncovered'}`
}

const formatTimestamp = (value: number): string =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' }).format(value)

const healthKey = (health: DeskHealth): string =>
  health.status === 'blocked' ? `blocked:${health.reason}` : health.status
const sameHealth = (a: DeskHealth, b: DeskHealth): boolean => healthKey(a) === healthKey(b)

/** One named thing the brief actually shows: a highlight, an inbox line or a cited source. */
const hasNamedItem = (brief: Brief): boolean =>
  (brief.workbook.status === 'ok' && brief.workbook.highlights.length > 0) ||
  brief.inbox.items.length > 0 ||
  (brief.narrative?.status === 'ok' && brief.narrative.manifest.length > 0)

/** The agent's own voice, first on the Desk: the source state leads in every state. */
const agentLead = (state: State): string => {
  if (state.status === 'loading') return 'One moment while I read your desk.'
  if (state.status === 'error') return "I couldn't read your desk just now."
  const { workbook } = state.data
  if (workbook.status === 'paused') return 'Workbook reading is paused. Resume it in Settings.'
  if (workbook.status === 'missing') {
    if (workbook.hadBaseline)
      return 'I had read your workbook before, but it is not there now. Check the data folder and try again.'
    return workbook.reason === 'file_missing'
      ? 'First look: workbook not found yet.'
      : "First look: I can't reach your data folder, so I have no workbook to read."
  }
  if (workbook.status === 'invalid') return "I found your workbook, but I couldn't read it."
  if (workbook.status === 'no-baseline')
    return `First look: I read your workbook at ${formatTimestamp(state.data.generatedAt)} and noted where things stand. From my next read on, I'll tell you what changed.`
  const { added, changed, removed } = workbook.counts
  const moved = added + changed + removed
  const waiting = state.data.inbox.unreadCount || state.data.inbox.items.length
  if (moved > 0 && waiting > 0)
    return 'Here is what moved since I last looked, and there is mail waiting in your inbox.'
  if (moved > 0) return 'Here is what moved since I last looked.'
  if (waiting > 0)
    return `I found ${waiting} ${waiting === 1 ? 'thing' : 'things'} waiting in your inbox.`
  return 'Your desk is quiet.'
}

const announcement = (state: State): string => {
  if (state.status === 'loading') return 'Loading opening brief…'
  if (state.status === 'error') return ''
  const workbook = state.data.workbook
  const suffix =
    state.lookedAgainAt === undefined
      ? ''
      : `I looked again at ${formatTimestamp(state.lookedAgainAt)}.`
  const base = ((): string => {
    if (workbook.status === 'paused') return 'Workbook reading is paused.'
    if (workbook.status === 'missing') {
      if (workbook.hadBaseline) return 'Workbook not found. Check the data folder and try again.'
      return workbook.reason === 'file_missing'
        ? 'Workbook not found. Add it and try again.'
        : 'No data folder is available. Check it and try again.'
    }
    if (workbook.status === 'invalid')
      return 'The workbook could not be read. Check it and try again.'
    if (workbook.status === 'no-baseline') return 'First look: workbook snapshot recorded.'
    const { added, changed, removed } = workbook.counts
    if (added + changed + removed !== 0) return 'Opening brief loaded with workbook changes.'
    return workbook.windowCovered
      ? 'Nothing changed in the last 24 hours.'
      : `Nothing changed since ${formatTimestamp(workbook.baselineCapturedAt)}.`
  })()
  return suffix ? `${base} ${suffix}` : base
}

function WorkbookSection({
  workbook,
  generatedAt,
}: {
  workbook: Brief['workbook']
  generatedAt: number
}): JSX.Element | null {
  if (workbook.status === 'missing') {
    if (workbook.hadBaseline)
      return <p>I had read it before, so check the data folder and try again.</p>
    return workbook.reason === 'file_missing' ? (
      <p>Add it to your data folder and I'll take another look.</p>
    ) : (
      <p>Check your data folder and I'll try again.</p>
    )
  }
  if (workbook.status === 'invalid') {
    return (
      <p>
        {workbook.reason ??
          'The workbook could not be read. Check the file size and format, then try again.'}
      </p>
    )
  }
  if (workbook.status === 'no-baseline' || workbook.status === 'paused') return null

  const timestamp = formatTimestamp(workbook.baselineCapturedAt)
  const { added, changed, removed } = workbook.counts
  const empty = added + changed + removed === 0
  return (
    <>
      {empty ? (
        <p
          title={
            workbook.windowCovered
              ? undefined
              : new Date(workbook.baselineCapturedAt).toLocaleString()
          }
        >
          {workbook.windowCovered
            ? 'Nothing changed in the last 24 hours'
            : `Nothing changed since ${timestamp}`}
        </p>
      ) : (
        <p
          title={
            workbook.windowCovered
              ? undefined
              : new Date(workbook.baselineCapturedAt).toLocaleString()
          }
        >
          {workbook.windowCovered
            ? 'In the last 24 hours'
            : generatedAt - workbook.baselineCapturedAt < 86_400_000
              ? `Since ${timestamp} (less than 24 hours)`
              : `Since ${timestamp}`}
          : {added} added, {changed} changed, {removed} removed
        </p>
      )}
      {workbook.highlights.length > 0 ? (
        <ul>
          {workbook.highlights.map((highlight) => (
            <li key={`${highlight.kind}:${highlight.id}`}>
              {highlight.text}:{' '}
              {highlight.amountCents !== undefined
                ? formatMoney(highlight.amountCents)
                : (highlight.amountText ?? '')}
              {highlight.kind === 'changed' &&
              highlight.deltaCents !== null &&
              BigInt(highlight.deltaCents) !== 0n
                ? ` (${highlight.deltaCents.startsWith('-') ? '' : '+'}${formatMoney(highlight.deltaCents)})`
                : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  )
}

const usableSourceName = (name: string | undefined, id: string): string | undefined => {
  const trimmed = name?.trim()
  return trimmed &&
    trimmed !== id &&
    !(id.length >= 8 && trimmed.includes(id.slice(0, 8))) &&
    !/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i.test(trimmed)
    ? trimmed
    : undefined
}

const sourceName = (entry: string, brief: Brief): string => {
  if (entry.startsWith('brief:workbook:highlight:')) {
    const highlight =
      brief.workbook.status === 'ok'
        ? brief.workbook.highlights.find(
            (item) => `brief:workbook:highlight:${item.kind}:${item.id}` === entry,
          )
        : undefined
    return usableSourceName(highlight?.text, highlight?.id ?? '') ?? 'Workbook change'
  }
  if (entry.startsWith('brief:inbox:item:')) {
    const id = entry.slice('brief:inbox:item:'.length)
    const title = brief.inbox.items.find((item) => item.id === id)?.title
    return usableSourceName(title, id) ?? 'An inbox item'
  }
  if (entry.startsWith('brief:memory:')) return 'A remembered note'
  if (entry.startsWith('brief:commitment:')) return 'A commitment'
  if (entry.startsWith('brief:more:')) return `+${entry.slice('brief:more:'.length)} more sources`
  if (entry.startsWith('brief:workbook:')) return 'Workbook status'
  return 'Source'
}

type Narrative = NonNullable<Brief['narrative']>
type NarrativeGap = BriefNarrativeCause | 'unavailable'

/**
 * Why no model call was made, or null when the narrative is real. An IPC
 * failure is never mistaken for a missing connection, and an unknown cause is
 * never guessed.
 */
const narrativeGap = (narrative: Narrative, unreachable = false): NarrativeGap | null => {
  if (unreachable || narrative.status !== 'error' || narrative.call !== null) return null
  return narrative.cause ?? 'unavailable'
}

/** What is missing, named once: the endpoint, the key, the stored value, or the switch. */
const gapLine = (gap: NarrativeGap, detail: string): string => {
  if (gap === 'disabled')
    return "AI calls are turned off, so I can't write the summary. Turning them back on is what will help; connecting again won't."
  // The stored-value message already says what to do; adding advice would contradict it.
  if (gap === 'unreadable' || gap === 'sample') return detail
  if (gap === 'no-key')
    return "I can show you what I have without a connection. The key is what's missing before I can write the summary."
  if (gap === 'invalid-endpoint')
    return "The endpoint that's saved isn't usable, so I can't write the summary. I'll write it in my own words once it's fixed."
  if (gap === 'no-endpoint')
    return "I can show you what I have without a connection. An endpoint is what's missing before I can write the summary."
  return "I can show you what I have without a connection. I'll write the summary once the connection works."
}

const SUMMARY_HEADING = 'mb-2 mt-5 text-base font-semibold'

function NarrativeSection({
  narrative,
  brief,
  unreachable,
}: {
  narrative: Narrative
  brief: Brief
  unreachable?: boolean | undefined
}): JSX.Element {
  const gap = narrativeGap(narrative, unreachable)
  if (gap) {
    return (
      <div data-narrative-state="unavailable" data-narrative-gap={gap}>
        <h2 className={SUMMARY_HEADING}>Summary</h2>
        <p className="m-0 text-sm text-[var(--muted)]">
          {gapLine(gap, narrative.status === 'error' ? narrative.message : '')}
        </p>
      </div>
    )
  }
  const text = narrative.status === 'error' ? narrative.message : narrative.text
  return (
    <div data-narrative-state={narrative.status}>
      <h2 className={SUMMARY_HEADING}>Summary</h2>
      <p
        role={narrative.status === 'error' ? 'alert' : undefined}
        className={narrative.status === 'error' ? 'm-0 text-sm text-[var(--bad)]' : 'm-0'}
      >
        {text}
      </p>
      {narrative.manifest.length > 0 ? (
        <details>
          <summary>What I used</summary>
          <ul>
            {narrative.manifest.map((entry) => (
              <li key={entry}>{sourceName(entry, brief)}</li>
            ))}
          </ul>
          <p>Prompt and answer text are kept in the local ledger on this machine.</p>
        </details>
      ) : null}
    </div>
  )
}

const pad2 = (value: number): string => String(value).padStart(2, '0')

const localDayKeyOf = (date: Date): string =>
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`

/** The digest stamp: its stored day and local time, plainly stale when it is not today's. */
const digestStamp = (digest: BriefDigest, today: Date): string => {
  const written = new Date(digest.writtenAt)
  const time = `${pad2(written.getHours())}:${pad2(written.getMinutes())}`
  if (digest.day === localDayKeyOf(today)) return `${digest.day} ${time}`
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  if (digest.day === localDayKeyOf(yesterday)) return `Yesterday's digest (${digest.day} ${time})`
  return `Digest from ${digest.day} ${time}`
}

/**
 * The stored digest is a separate historical snapshot, not the latest Inbox
 * count. The activity shortcut appears only if the host wires navigation.
 */
function DigestSection({
  digest,
  onOpenActivity,
}: {
  readonly digest: BriefDigest
  readonly onOpenActivity?: (() => void) | undefined
}): JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const stampId = useId()
  const writtenAt = new Date(digest.writtenAt)
  const long = digest.text.length > 200
  return (
    <section
      aria-label="Daily digest snapshot"
      aria-describedby={stampId}
      data-brief-digest="true"
      className="mt-6 min-w-0 rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface-2)] p-4 [overflow-wrap:anywhere]"
    >
      <h2 className="m-0 mb-1 text-base font-semibold">Daily digest</h2>
      <p id={stampId} className="mt-0 mb-2 text-xs text-[var(--muted)]">
        Saved snapshot ·{' '}
        <time dateTime={Number.isFinite(writtenAt.getTime()) ? writtenAt.toISOString() : undefined}>
          {digestStamp(digest, new Date())}
        </time>
        {' · Counts reflect that pass, not the latest Inbox.'}
      </p>
      <p className={expanded || !long ? 'm-0' : 'm-0 line-clamp-4'}>{digest.text}</p>
      {long ? (
        <button
          type="button"
          className="mt-2 cursor-pointer text-sm text-[var(--muted)] underline"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      ) : null}
      {onOpenActivity ? (
        <div className="mt-3">
          <button type="button" onClick={onOpenActivity} className={BUTTON}>
            Open the activity trail
          </button>
        </div>
      ) : null}
    </section>
  )
}

export function DeskView({
  onHealthChange,
  onOpenActivity,
  onOpenCalendar,
  onOpenInbox,
}: {
  readonly onOpenInbox?: ((target: InboxTarget) => void) | undefined
  readonly onOpenCalendar?: ((meeting: MeetingTarget) => void) | undefined
  readonly onHealthChange?: ((health: DeskHealth) => void) | undefined
  readonly onOpenActivity?: (() => void) | undefined
}): JSX.Element {
  const [{ state, health }, setSnapshot] = useState<DeskSnapshot>({
    state: { status: 'loading' },
    health: { status: 'unknown' },
  })
  const [request, setRequest] = useState<BriefRequest>({ mode: 'open' })
  const currentRead = useRef<BriefRead>({ request, pending: true })
  const probing = useRef<BriefRead | null>(null)
  const retryPhase = useRef<'idle' | 'queued' | 'running' | 'refresh-after'>('idle')
  const startRead = useCallback((request: BriefRequest) => {
    currentRead.current = { request, pending: true }
    setRequest(request)
  }, [])
  const refreshQuietly = useCallback(() => {
    if (retryPhase.current === 'idle') startRead({ mode: 'quiet' })
    else if (retryPhase.current === 'running') retryPhase.current = 'refresh-after'
  }, [startRead])
  useEffect(() => {
    const retireProbeRead = () => {
      const active = currentRead.current
      if (probing.current === active || (active.pending && active.request.mode === 'reconcile'))
        refreshQuietly()
    }
    const unsubscribe = subscribeReadinessChanged(retireProbeRead)
    const unsubscribeSources = window.desk.onSourcesChanged?.(retireProbeRead)
    return () => {
      unsubscribe()
      unsubscribeSources?.()
    }
  }, [refreshQuietly])
  useEffect(() => subscribeInboxChanged(refreshQuietly), [refreshQuietly])
  // A completed loop pass pushes loop:changed once; refetch the brief quietly
  // so a freshly written digest appears without a manual retry or narrative.
  useEffect(() => {
    if (typeof window.desk.onLoopChanged !== 'function') return undefined
    return window.desk.onLoopChanged(() => {
      refreshQuietly()
    })
  }, [refreshQuietly])
  useFaceWait(useId(), {
    active: state.status === 'loading',
    label: 'Reading your desk',
    quiet: state.status === 'error',
    mood: 'working',
  })
  useEffect(() => {
    onHealthChange?.(health)
  }, [health, onHealthChange])
  useEffect(() => {
    if (health.status !== 'blocked') return undefined
    if (
      typeof window.desk.getDataSource !== 'function' ||
      typeof window.desk.checkDataSource !== 'function' ||
      typeof window.desk.listInbox !== 'function'
    ) {
      return undefined
    }
    let active = true
    const timer = window.setInterval(() => {
      const owner = currentRead.current
      if (probing.current !== null || owner.pending || retryPhase.current !== 'idle') return
      probing.current = owner
      const ownsProbe = () => active && currentRead.current === owner
      void (async () => {
        const located = await window.desk.getDataSource()
        if (!located.ok || !ownsProbe()) return
        const [source, inbox] = await Promise.all([
          window.desk.checkDataSource(located.data.path),
          window.desk.listInbox(),
        ])
        if (!ownsProbe()) return
        const observed: DeskHealth | null = !inbox.ok
          ? { status: 'blocked', reason: 'inbox' }
          : !source.ok || source.data.status === 'missing'
            ? null
            : source.data.status === 'invalid'
              ? { status: 'blocked', reason: 'workbook' }
              : { status: 'healthy' }
        if (observed && !sameHealth(health, observed))
          startRead({ mode: 'reconcile', before: health })
      })()
        .catch(() => {})
        .finally(() => {
          probing.current = null
        })
    }, DESK_HEALTH_RETRY_MS)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [health, startRead])

  useEffect(() => {
    const read = currentRead.current
    if (read.request !== request) return undefined
    let active = true
    const owns = () => active && currentRead.current === read
    const publish = (state: SettledBrief) => {
      if (!owns()) return
      read.pending = false
      const next = deriveDeskHealth({
        brief: state.status === 'success' ? state.data : null,
        error: state.status === 'error' ? state.error : null,
      })
      setSnapshot((previous) => ({
        state,
        health: sameHealth(previous.health, next) ? previous.health : next,
      }))
      if (request.mode === 'reconcile' && !sameHealth(request.before, next))
        notifyReadinessChanged()
    }
    const fail = (error: IpcError) => {
      if (request.mode !== 'reconcile' || error.code !== 'INTERNAL')
        publish({ status: 'error', error })
    }
    const run = async (): Promise<void> => {
      if (!owns()) return
      const retried = request.mode === 'retry'
      const quiet = request.mode === 'quiet' || request.mode === 'reconcile'
      const requestedSummary = request.mode === 'summary'
      const foreground = retried || requestedSummary
      if (foreground && retryPhase.current === 'queued') retryPhase.current = 'running'
      try {
        const result = await window.desk.getBrief()
        if (!owns()) return
        if (!result.ok) {
          fail(result.error)
          return
        }
        recordOnboardingEvent('first_brief_rendered')
        // Activation is the first real brief that names something, never a sample
        // desk and never an empty first look. Main keeps only the first row.
        if (!result.data.sample && hasNamedItem(result.data)) {
          recordOnboardingEvent('onboarding_activated')
        }
        const needsNarrative =
          !quiet &&
          !result.data.sample &&
          (requestedSummary || result.data.backgroundAi !== false) &&
          !result.data.narrative &&
          typeof window.desk.getBriefNarrative === 'function'
        const lookedAgainAt =
          retried &&
          (result.data.workbook.status === 'missing' || result.data.workbook.status === 'invalid')
            ? result.data.generatedAt
            : undefined
        publish({
          status: 'success',
          data: result.data,
          narrativePending: needsNarrative,
          sampleFocusOrigin:
            result.data.sample && request.mode === 'quiet' ? request.sampleFocusOrigin : undefined,
          lookedAgainAt,
        })
        if (!needsNarrative) return
        try {
          const written = await (requestedSummary
            ? window.desk.getBriefNarrative(result.data.generatedAt, 'owner-requested')
            : window.desk.getBriefNarrative(result.data.generatedAt))
          if (!owns()) return
          const narrative = written.ok
            ? written.data
            : {
                status: 'error' as const,
                message: 'The agent could not write the brief. Please try again.',
                call: null,
                manifest: [],
                retryable: true,
              }
          publish({
            status: 'success',
            data: { ...result.data, narrative },
            narrativeUnreachable: !written.ok,
            lookedAgainAt,
          })
        } catch {
          if (owns())
            publish({
              status: 'success',
              data: {
                ...result.data,
                narrative: {
                  status: 'error',
                  message: 'The agent could not write the brief. Please try again.',
                  call: null,
                  manifest: [],
                  retryable: true,
                },
              },
              narrativeUnreachable: true,
              lookedAgainAt,
            })
        }
      } catch {
        if (owns()) fail({ code: 'INTERNAL', message: 'The main process did not respond.' })
      } finally {
        if (owns()) {
          read.pending = false
          if (foreground) {
            const again = retryPhase.current === 'refresh-after'
            retryPhase.current = 'idle'
            if (again) refreshQuietly()
          }
        }
      }
    }
    void run()
    return () => {
      active = false
    }
  }, [request, refreshQuietly])

  const retry = (): void => {
    if (retryPhase.current !== 'idle') return
    retryPhase.current = 'queued'
    if (
      state.status !== 'success' ||
      state.data.narrative?.status !== 'error' ||
      state.data.workbook.status === 'missing' ||
      state.data.workbook.status === 'invalid'
    ) {
      setSnapshot(({ health }) => ({ state: { status: 'loading' }, health }))
    }
    startRead({ mode: 'retry' })
  }
  const requestSummary = (): void => {
    if (retryPhase.current !== 'idle') return
    retryPhase.current = 'queued'
    startRead({ mode: 'summary' })
  }
  const refreshAfterSampleActivation = (origin: HTMLButtonElement): void => {
    if (retryPhase.current === 'idle') startRead({ mode: 'quiet', sampleFocusOrigin: origin })
    else refreshQuietly()
  }
  const sampleStatus = useRef<HTMLParagraphElement>(null)
  const sampleFocusOrigin = state.status === 'success' ? state.sampleFocusOrigin : undefined
  useEffect(() => {
    if (!sampleFocusOrigin) return
    // The old button may have unmounted. Never steal focus if the owner moved
    // to another control while the explicit activation was loading.
    if (document.activeElement === document.body || document.activeElement === sampleFocusOrigin)
      sampleStatus.current?.focus()
  }, [sampleFocusOrigin])
  const [sampleError, setSampleError] = useState<string | null>(null)
  const [clearingSamples, setClearingSamples] = useState(false)
  const clearSamples = async (): Promise<void> => {
    if (clearingSamples) return
    setClearingSamples(true)
    setSampleError(null)
    try {
      const result = await window.desk.clearSampleDesk()
      if (!result.ok) {
        setSampleError(result.error.message)
        return
      }
      refreshQuietly()
    } catch {
      setSampleError('The main process did not respond.')
    } finally {
      setClearingSamples(false)
    }
  }
  const narrative = state.status === 'success' ? state.data.narrative : undefined
  const canWriteSummary =
    state.status === 'success' &&
    state.data.backgroundAi === false &&
    !state.data.sample &&
    !state.narrativePending &&
    narrative?.status !== 'ok'
  const canRetry =
    state.status === 'error' ||
    (state.status === 'success' &&
      (state.data.workbook.status === 'missing' ||
        state.data.workbook.status === 'invalid' ||
        (state.data.backgroundAi !== false &&
          narrative?.status === 'error' &&
          narrative.retryable &&
          narrativeGap(narrative, state.narrativeUnreachable) === null)))

  return (
    <section
      // The named region is the readiness signal other surfaces wait on: it only claims
      // "Opening brief" once loaded. The status region inside still announces loading.
      aria-label={state.status === 'loading' ? 'Brief is loading' : 'Opening brief'}
      data-brief-state={
        state.status === 'success' ? workbookState(state.data.workbook) : state.status
      }
      data-desk-health={health.status}
      data-error-code={state.status === 'error' ? state.error.code : undefined}
      className="max-w-[620px] text-sm leading-relaxed"
    >
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement(state)}
      </p>
      <p data-brief-voice="lead" className="m-0 mb-5 text-base leading-relaxed text-[var(--text)]">
        {agentLead(state)}
      </p>
      {state.status === 'error' && (
        <p role="alert">The opening brief could not be loaded. Please try again.</p>
      )}
      {state.status === 'success' && (
        <>
          {state.data.sample ? (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface-2)] px-3 py-2">
              <p
                ref={sampleStatus}
                tabIndex={-1}
                role="status"
                className="m-0 text-xs text-[var(--text-2)]"
              >
                You are looking at sample data.
              </p>
              <button
                type="button"
                className={`${BUTTON} px-2.5 py-1 text-xs`}
                disabled={clearingSamples}
                onClick={() => void clearSamples()}
              >
                {clearingSamples ? 'Clearing…' : 'Clear samples'}
              </button>
            </div>
          ) : null}
          {sampleError ? (
            <p role="alert" className="m-0 mb-3 text-xs text-[var(--bad)]">
              {sampleError}
            </p>
          ) : null}
          <h2 className="mb-2 text-base font-semibold">
            Opening brief
            {state.data.sample ? (
              <span className="ml-2 rounded-[var(--r-field)] border border-[var(--rule)] px-1.5 py-0.5 text-xs font-medium tracking-wide text-[var(--muted)] uppercase">
                Sample
              </span>
            ) : null}
          </h2>
          <WorkbookSection workbook={state.data.workbook} generatedAt={state.data.generatedAt} />
          {(state.data.workbook.status === 'missing' && !state.data.workbook.hadBaseline) ||
          state.data.workbook.status === 'invalid' ? (
            <DeskDataRecovery
              onChanged={refreshQuietly}
              onSampleActivated={refreshAfterSampleActivation}
            />
          ) : null}
          <SourceFreshnessPanel />
        </>
      )}
      {state.status === 'error' && canRetry && (
        <button type="button" onClick={retry} className={BUTTON}>
          Retry
        </button>
      )}
      {state.status === 'success' && (
        <>
          <h2 className="mb-2 mt-5 text-base font-semibold">Inbox</h2>
          <p className="m-0 mb-2 text-sm">
            <strong>{state.data.inbox.unreadCount} unread</strong>
            <span className="text-xs text-[var(--muted)]"> · Latest brief</span>
          </p>
          <ul>
            {state.data.inbox.items.map((item) => (
              <li key={item.id}>
                {onOpenInbox ? (
                  <button
                    type="button"
                    className={`${SOURCE_LINK} max-w-full [overflow-wrap:anywhere]`}
                    aria-label={`Open message: ${item.title}`}
                    onClick={() => onOpenInbox({ kind: 'item', id: item.id })}
                  >
                    {item.title} — {isMailThreadItemId(item.id) ? 'mail' : item.source}
                  </button>
                ) : (
                  <>
                    {item.title} — {item.source}
                  </>
                )}
              </li>
            ))}
          </ul>
          {canRetry && (
            <>
              <button type="button" onClick={retry} className={BUTTON}>
                Retry
              </button>
              {state.lookedAgainAt !== undefined ? (
                <p className="mt-2 mb-0 text-xs text-[var(--muted)]">
                  I looked again at {formatTimestamp(state.lookedAgainAt)}.
                </p>
              ) : null}
            </>
          )}
          {state.data.commitment ? (
            <div data-brief-commitment="true">
              <h2 className="mb-2 mt-5 text-base font-semibold">Key commitment</h2>
              <p className="m-0">
                {state.data.commitment.meetingSummary} at{' '}
                {formatTimestamp(state.data.commitment.meetingStartsAt)} (tracked)
              </p>
              {onOpenCalendar ? (
                <button
                  type="button"
                  className={SOURCE_LINK}
                  onClick={() => {
                    const meeting = state.data.commitment
                    if (meeting)
                      onOpenCalendar({ uid: meeting.meetingUid, startsAt: meeting.meetingStartsAt })
                  }}
                >
                  View tracked meeting in Calendar
                </button>
              ) : null}
              {state.data.commitment.openItems.length > 0 ? (
                <ul>
                  {state.data.commitment.openItems.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              ) : (
                <p>Every tracked item is checked off.</p>
              )}
              <p>{state.data.commitment.ownerOpenCount} owner commitments open</p>
            </div>
          ) : null}
          {canWriteSummary ? (
            <div className="mt-3 flex flex-col items-start gap-1">
              <button type="button" className={BUTTON} onClick={requestSummary}>
                Write AI summary
              </button>
              <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">
                Sends relevant work details to your configured AI provider.
              </p>
            </div>
          ) : null}
          {state.narrativePending || state.data.narrative ? (
            <>
              {state.narrativePending ? <p>I'm writing the summary…</p> : null}
              {state.data.narrative ? (
                <NarrativeSection
                  narrative={state.data.narrative}
                  brief={state.data}
                  unreachable={state.narrativeUnreachable}
                />
              ) : null}
            </>
          ) : null}
          <CommitmentCard onOpenCalendar={onOpenCalendar} />
          {state.data.digest ? (
            <DigestSection digest={state.data.digest} onOpenActivity={onOpenActivity} />
          ) : null}
        </>
      )}
    </section>
  )
}
