import { type JSX, useEffect, useState } from 'react'
import type { AiReadinessStatus } from '../../shared/ipc-contract'
import type { WorkSourceId, WorkSourceState } from '../../shared/work-view'
import { subscribeInboxChanged } from './inbox-refresh'
import { subscribeReadinessChanged } from './readiness-refresh'

/** What the header pill knows about the AI connection. */
export type AiConnection =
  | { readonly status: 'checking' }
  | { readonly status: 'ready' }
  | { readonly status: 'off' }
  | { readonly status: 'no-endpoint' }
  | { readonly status: 'invalid-endpoint' }
  | { readonly status: 'no-key' }
  | { readonly status: 'unreadable-key' }
  | { readonly status: 'unknown' }

export interface SourcesSnapshot {
  readonly status: 'idle' | 'ready' | 'error'
  readonly sources: readonly WorkSourceState[]
  /**
   * True while the desk reads the labelled sample folder. Optional so older
   * fixtures stay valid and mean not sample, matching the work view schema.
   */
  readonly sample?: boolean | undefined
}

export interface Readiness {
  readonly state: 'checking' | 'ready' | 'partial' | 'setup'
  readonly label: string
  readonly detail: string
}

const AI_DETAIL: Record<Exclude<AiConnection['status'], 'ready' | 'checking'>, string> = {
  off: 'AI calls are turned off.',
  'no-endpoint': 'No AI endpoint is saved.',
  'invalid-endpoint': 'The saved AI endpoint is not a valid http(s) URL.',
  'no-key': 'No AI key is saved.',
  'unreadable-key': 'The saved AI key could not be read.',
  unknown: 'The AI connection could not be checked.',
}

const AI_STATUS: Record<AiReadinessStatus, AiConnection['status']> = {
  ready: 'ready',
  off: 'off',
  'no-endpoint': 'no-endpoint',
  'invalid-endpoint': 'invalid-endpoint',
  'no-key': 'no-key',
  'unreadable-key': 'unreadable-key',
  unknown: 'unknown',
}

const SOURCE_LABEL: Record<WorkSourceId, string> = {
  workbook: 'the workbook',
  calendar: 'the calendar',
  mail: 'mail',
}

/** "a", "a and b", "a, b and c" - no Oxford comma, matching the desk's voice. */
const joinWords = (words: readonly string[]): string => {
  if (words.length <= 1) return words[0] ?? ''
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
}

const sourcesReady = (sources: SourcesSnapshot): boolean =>
  sources.status === 'ready' &&
  sources.sources.every(
    (source) =>
      source.status !== 'paused' &&
      (source.configured === false || source.status !== 'unavailable'),
  )

const sourcesDetail = (sources: SourcesSnapshot): string => {
  if (sources.status === 'error') return 'The local sources could not be read.'
  const unavailable = sources.sources
    .filter((source) => source.configured !== false && source.status === 'unavailable')
    .map((source) => SOURCE_LABEL[source.id])
  const paused = sources.sources.some(
    (source) => source.id === 'workbook' && source.status === 'paused',
  )
    ? 'Workbook reading is paused.'
    : ''
  if (unavailable.length === 0) return paused
  const phrase = joinWords(unavailable)
  const problem = `${phrase[0]?.toUpperCase()}${phrase.slice(1)} ${unavailable.length === 1 ? 'is' : 'are'} unavailable.`
  return [paused, problem].filter(Boolean).join(' ')
}

/**
 * The one rule for the pill: `Ready` needs both halves, and never sample data.
 * Anything else is `Partial` when one half works and `Setup needed` when
 * neither does, and the label is a word, never a colour. While the sample is
 * active the pill names it, so sample sources can never read as a real setup.
 */
export const deriveReadiness = (ai: AiConnection, sources: SourcesSnapshot): Readiness => {
  if (ai.status === 'checking' || sources.status === 'idle') {
    return {
      state: 'checking',
      label: 'Checking…',
      detail: 'Checking the AI connection and the local sources.',
    }
  }
  const aiReady = ai.status === 'ready'
  const localReady = sourcesReady(sources)
  const sample = sources.sample === true
  if (aiReady && localReady && !sample) {
    return {
      state: 'ready',
      label: 'Ready',
      detail: 'The AI connection and every configured local source are available.',
    }
  }
  const aiDetail = ai.status === 'ready' ? '' : AI_DETAIL[ai.status]
  const sampleDetail = sample ? 'You are looking at sample data, not a real setup.' : ''
  const detail = [sampleDetail, aiDetail, sourcesDetail(sources)].filter(Boolean).join(' ')
  return aiReady || localReady
    ? { state: 'partial', label: 'Partial', detail }
    : { state: 'setup', label: 'Setup needed', detail }
}

const readAiConnection = async (): Promise<AiConnection> => {
  if (typeof window.desk.getAiReadiness !== 'function') return { status: 'unknown' }
  try {
    const result = await window.desk.getAiReadiness()
    return result.ok ? { status: AI_STATUS[result.data.status] } : { status: 'unknown' }
  } catch {
    return { status: 'unknown' }
  }
}

const readSources = async (): Promise<SourcesSnapshot> => {
  if (typeof window.desk.getWorkView !== 'function') return { status: 'error', sources: [] }
  try {
    const result = await window.desk.getWorkView()
    return result.ok
      ? { status: 'ready', sources: result.data.sources, sample: result.data.sample === true }
      : { status: 'error', sources: [] }
  } catch {
    return { status: 'error', sources: [] }
  }
}

/**
 * Reads both halves and re-reads on a signal - a saved setting or key, a mail
 * change, an inbox change - so no restart and no polling is needed. A refresh
 * keeps the last reading until the new one arrives, so returning to the desk
 * never flashes `Checking…`.
 */
export const useReadiness = (): Readiness => {
  const [ai, setAi] = useState<AiConnection>({ status: 'checking' })
  const [sources, setSources] = useState<SourcesSnapshot>({ status: 'idle', sources: [] })
  const [revision, setRevision] = useState(0)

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
    void Promise.all([readAiConnection(), readSources()]).then(([nextAi, nextSources]) => {
      if (!active) return
      setAi(nextAi)
      setSources(nextSources)
    })
    return () => {
      active = false
    }
  }, [revision])

  return deriveReadiness(ai, sources)
}

/**
 * The header status. It is deliberately a plain word: colour alone never says
 * whether the agent is ready. The reason is rendered as visible text beside it
 * (and inside the live region), so a keyboard user reads it without needing a
 * focus stop or a hover tooltip.
 */
export function ReadinessPill(): JSX.Element {
  const readiness = useReadiness()
  return (
    <div
      role="status"
      data-readiness={readiness.state}
      className="flex max-w-[340px] flex-col items-end gap-1 text-right"
    >
      <span className="rounded-full border border-[var(--rule)] px-2.5 py-1 text-xs text-[var(--muted)]">
        {readiness.label}
      </span>
      {readiness.state === 'ready' || readiness.state === 'checking' ? null : (
        <span data-readiness-detail className="text-xs leading-snug text-[var(--muted)]">
          {readiness.detail}
        </span>
      )}
    </div>
  )
}
