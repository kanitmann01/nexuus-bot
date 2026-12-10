import { type JSX, useEffect, useState, useSyncExternalStore } from 'react'
import { AI_KEY_SECRET_NAME } from '../../shared/first-run'
import { isLoopbackUrl } from '../../shared/loopback'
import type { WorkSourceId } from '../../shared/work-view'
import {
  getSourcesSnapshot,
  type SourcesSnapshot,
  subscribeReadinessChanged,
  subscribeSources,
} from './readiness-signals'

/** What the header pill knows about the AI connection. */
export type AiConnection =
  | { readonly status: 'checking' }
  | { readonly status: 'ready' }
  | { readonly status: 'off' }
  | { readonly status: 'no-endpoint' }
  | { readonly status: 'no-key' }
  | { readonly status: 'unreadable-key' }
  | { readonly status: 'unknown' }

export interface Readiness {
  readonly state: 'checking' | 'ready' | 'partial' | 'setup'
  readonly label: string
  readonly detail: string
}

const AI_DETAIL: Record<Exclude<AiConnection['status'], 'ready' | 'checking'>, string> = {
  off: 'AI calls are turned off.',
  'no-endpoint': 'No AI endpoint is saved.',
  'no-key': 'No AI key is saved.',
  'unreadable-key': 'The saved AI key could not be read.',
  unknown: 'The AI connection could not be checked.',
}

const SOURCE_LABEL: Record<WorkSourceId, string> = {
  workbook: 'the workbook',
  calendar: 'the calendar',
  mail: 'mail',
}

const sourcesReady = (sources: SourcesSnapshot): boolean =>
  sources.status === 'ready' && sources.sources.every((source) => source.status !== 'unavailable')

const sourcesDetail = (sources: SourcesSnapshot): string => {
  if (sources.status === 'error') return 'The local sources could not be read.'
  if (sources.status !== 'ready') return 'The local sources are still being checked.'
  const unavailable = sources.sources
    .filter((source) => source.status === 'unavailable')
    .map((source) => SOURCE_LABEL[source.id])
  if (unavailable.length === 0) return ''
  return `${unavailable.join(', ')} ${unavailable.length === 1 ? 'is' : 'are'} unavailable.`
}

/**
 * The one rule for the pill: `Ready` needs both halves. Anything else is
 * `Partial` when one half works and `Setup needed` when neither does, and the
 * label is a word, never a colour.
 */
export const deriveReadiness = (ai: AiConnection, sources: SourcesSnapshot): Readiness => {
  if (ai.status === 'checking' || sources.status === 'idle' || sources.status === 'loading') {
    return {
      state: 'checking',
      label: 'Checking…',
      detail: 'Checking the AI connection and the local sources.',
    }
  }
  const aiReady = ai.status === 'ready'
  const localReady = sourcesReady(sources)
  if (aiReady && localReady) {
    return {
      state: 'ready',
      label: 'Ready',
      detail: 'The AI connection and every local source are available.',
    }
  }
  const aiDetail = ai.status === 'ready' ? '' : AI_DETAIL[ai.status]
  const detail = [aiDetail, sourcesDetail(sources)].filter(Boolean).join(' ')
  return aiReady || localReady
    ? { state: 'partial', label: 'Partial', detail }
    : { state: 'setup', label: 'Setup needed', detail }
}

/**
 * Reads the AI connection from settings: the master switch, a saved endpoint,
 * and - for a non-local endpoint - a key that is both present and readable. A
 * local server needs no key, the same rule the model client applies.
 */
const readAiConnection = async (): Promise<AiConnection> => {
  if (typeof window.desk.listSettings !== 'function') return { status: 'unknown' }
  try {
    const result = await window.desk.listSettings()
    if (!result.ok) return { status: 'unknown' }
    const entries = new Map(result.data.map((entry) => [entry.key, entry]))
    if (entries.get('endpoint_enabled')?.value === false) return { status: 'off' }
    const base = entries.get('llm_base')?.value
    const baseUrl = typeof base === 'string' ? base.trim() : ''
    if (!baseUrl) return { status: 'no-endpoint' }
    if (isLoopbackUrl(baseUrl)) return { status: 'ready' }
    if (entries.get('llm_key')?.hasValue !== true) return { status: 'no-key' }
    if (typeof window.desk.getSecret !== 'function') return { status: 'ready' }
    // Existence is not readability: a stored row can fail to decrypt if the OS
    // keychain refuses its key. Only the envelope is inspected; the value is
    // discarded and never rendered or stored.
    const secret = await window.desk.getSecret(AI_KEY_SECRET_NAME)
    if (!secret.ok) return { status: 'unreadable-key' }
    return secret.data.value?.trim() ? { status: 'ready' } : { status: 'no-key' }
  } catch {
    return { status: 'unknown' }
  }
}

/** Combines the live AI connection with the sources the work view published. */
export const useReadiness = (): Readiness => {
  const sources = useSyncExternalStore(subscribeSources, getSourcesSnapshot, getSourcesSnapshot)
  const [ai, setAi] = useState<AiConnection>({ status: 'checking' })
  const [revision, setRevision] = useState(0)

  useEffect(() => subscribeReadinessChanged(() => setRevision((value) => value + 1)), [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: a refresh signal bumps revision to re-read.
  useEffect(() => {
    let active = true
    void readAiConnection().then((next) => {
      if (active) setAi(next)
    })
    return () => {
      active = false
    }
  }, [revision])

  return deriveReadiness(ai, sources)
}

/**
 * The header status. It is deliberately a plain word: colour alone never says
 * whether the agent is ready, and the full reason is available as the title
 * and to a screen reader.
 */
export function ReadinessPill(): JSX.Element {
  const readiness = useReadiness()
  return (
    <span
      role="status"
      data-readiness={readiness.state}
      title={readiness.detail}
      className="rounded-full border border-[var(--rule)] px-2.5 py-1 text-xs text-[var(--muted)]"
    >
      {readiness.label}
      <span className="sr-only">. {readiness.detail}</span>
    </span>
  )
}
