import Database from 'better-sqlite3'
import type { Brief, BriefCommitment, BriefDigest } from '../../shared/brief'
import type { InboxItem } from '../../shared/ipc-contract'
import {
  decimalToCents,
  isMappedDeltaResult,
  type MappedRow,
  type WorkbookDeltaResult,
  type WorkbookRow,
} from '../../shared/workbook'
import { WorkbookDeltaError, type WorkbookDeltaErrorCode } from '../workbook/workbook-delta-service'
import { workbookPath } from '../workbook/workbook-files'

/** A known workbook failure, or one the reader could not name. */
export type WorkbookReadFailureCode = WorkbookDeltaErrorCode | 'unreadable'

export interface ComposeBriefInput {
  workbook:
    | { ok: true; result: WorkbookDeltaResult }
    | { ok: false; code: WorkbookReadFailureCode; message?: string | undefined }
  inbox: readonly InboxItem[]
  dataSourcePath: string
  /** A snapshot already exists for this source, so a missing workbook is a break. */
  hadBaseline?: boolean
  /** The desk is showing labelled sample data instead of the user's workbook. */
  sample?: boolean
  /**
   * Cache-only key commitment section, built by the caller from an already
   * cached breakdown. Absent sections stay absent: the brief never generates.
   */
  commitment?: BriefCommitment
  /**
   * The latest stored digest, read by the caller from the digest store.
   * Absent before the first digest exists; reads never write one.
   */
  digest?: BriefDigest
  now: number
}

const isUnreadableFile = (error: unknown): boolean =>
  error instanceof Error &&
  'code' in error &&
  (error.code === 'ENOENT' || error.code === 'EACCES' || error.code === 'EPERM')

export const captureWorkbook = async (
  read: () => WorkbookDeltaResult | Promise<WorkbookDeltaResult>,
): Promise<ComposeBriefInput['workbook']> => {
  try {
    return { ok: true, result: await read() }
  } catch (error) {
    if (error instanceof WorkbookDeltaError)
      return {
        ok: false,
        code: error.code,
        ...(error.code === 'mapping_invalid' ? { message: error.message } : {}),
      }
    // An unreadable file (EACCES, a vanished folder) is still the workbook's
    // failure, not the whole desk's. A programmer error stays one.
    if (isUnreadableFile(error)) return { ok: false, code: 'unreadable' }
    throw error
  }
}

/** The inbox store could not be read; the brief cannot claim it is reachable. */
export class InboxUnavailableError extends Error {
  constructor(cause: unknown) {
    super('The inbox store could not be read.', { cause })
    this.name = 'InboxUnavailableError'
  }
}

/** A SQLite failure, directly or wrapped by the query layer. */
const isInboxStoreFailure = (error: unknown): boolean =>
  error instanceof Database.SqliteError ||
  (error instanceof Error && error.cause instanceof Database.SqliteError)

/** Read the inbox, naming a store failure so the IPC layer can report it. */
export const captureInbox = (read: () => readonly InboxItem[]): readonly InboxItem[] => {
  try {
    return read()
  } catch (error) {
    // A programmer error stays a programmer error; only the store is blamed.
    if (isInboxStoreFailure(error)) throw new InboxUnavailableError(error)
    throw error
  }
}

type Highlight = Extract<Brief['workbook'], { status: 'ok' }>['highlights'][number]

const compareId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const magnitude = (value: string): bigint => {
  const n = BigInt(value)
  return n < 0n ? -n : n
}
const rank = (a: Highlight, b: Highlight): number => {
  // Ranking only: a highlight without cents ranks as zero magnitude. Nothing
  // displayed ever shows that fallback as money.
  const aMagnitude = magnitude(a.deltaCents ?? a.amountCents ?? '0')
  const bMagnitude = magnitude(b.deltaCents ?? b.amountCents ?? '0')
  return aMagnitude > bMagnitude ? -1 : aMagnitude < bMagnitude ? 1 : compareId(a.id, b.id)
}
/**
 * Cents text safe to expand into a BigInt: at most 128 digits, matching the
 * row schema cap. An over-cap legacy amount (only possible from a crafted
 * delta, never a validated read) shows its stored text and omits cents
 * instead of expanding unbounded digits.
 */
const boundedCents = (value: string): string | null => (/^-?\d{1,128}$/.test(value) ? value : null)

const rowHighlight = (kind: 'added' | 'removed', row: WorkbookRow): Highlight => {
  const cents = boundedCents(row.amountCents)
  return {
    kind,
    id: row.id,
    text: row.text,
    ...(cents !== null ? { amountCents: cents } : { amountText: row.amountCents }),
    deltaCents: null,
  }
}

/**
 * A mapped row in the brief highlight vocabulary: the deal names the row and
 * leads the text, region and stage describe it, and the canonical amount
 * text becomes exact integer cents by string arithmetic (never a float).
 * Validated reads always carry a plain-decimal amount; should one ever not
 * convert, the highlight shows the canonical text itself (amountText) and
 * omits cents, never a fabricated zero.
 */
const mappedHighlight = (kind: 'added' | 'removed' | 'changed', row: MappedRow): Highlight => {
  const cents = decimalToCents(row.amount.canonical)
  return {
    kind,
    id: row.deal.display,
    text: [row.deal.display, row.region.display, row.stage.display]
      .map((value) => value.trim())
      .filter((value) => value !== '')
      .join(' · '),
    ...(cents !== null ? { amountCents: cents } : { amountText: row.amount.canonical }),
    deltaCents: null,
  }
}

const workbookSection = (input: ComposeBriefInput): Brief['workbook'] => {
  if (!input.workbook.ok) {
    if (input.workbook.code === 'paused') return { status: 'paused' }
    const expectedPath = workbookPath(input.dataSourcePath)
    const { code } = input.workbook
    if (code === 'no_data_source' || code === 'file_missing') {
      return {
        status: 'missing',
        reason: code,
        expectedPath,
        ...(input.hadBaseline ? { hadBaseline: true } : {}),
      }
    }
    return {
      status: 'invalid',
      expectedPath,
      ...(input.workbook.ok === false && input.workbook.message
        ? { reason: input.workbook.message }
        : {}),
    }
  }
  const { result } = input.workbook
  if (result.status === 'no-baseline') return { status: 'no-baseline' }
  if (result.baselineCapturedAt === null) throw new Error('Workbook baseline missing')
  if (isMappedDeltaResult(result)) {
    const { added, changed, removed } = result.delta
    const mappedChanges: Highlight[] = changed.map(({ before, after }) => {
      const base = mappedHighlight('changed', after)
      const beforeCents = decimalToCents(before.amount.canonical)
      // A delta in cents exists only when both sides converted exactly.
      const deltaCents =
        base.amountCents !== undefined && beforeCents !== null
          ? (BigInt(base.amountCents) - BigInt(beforeCents)).toString()
          : null
      return { ...base, deltaCents }
    })
    return {
      status: 'ok',
      baselineCapturedAt: result.baselineCapturedAt,
      windowCovered: result.windowCovered,
      counts: { added: added.length, changed: changed.length, removed: removed.length },
      highlights: [
        ...mappedChanges.sort(rank),
        ...added.map((row) => mappedHighlight('added', row)).sort(rank),
        ...removed.map((row) => mappedHighlight('removed', row)).sort(rank),
      ].slice(0, 3),
    }
  }
  const { added, changed, removed } = result.delta
  const changes: Highlight[] = changed.map(({ before, after }) => {
    const afterCents = boundedCents(after.amountCents)
    const beforeCents = boundedCents(before.amountCents)
    return {
      kind: 'changed' as const,
      id: after.id,
      text: after.text,
      ...(afterCents !== null ? { amountCents: afterCents } : { amountText: after.amountCents }),
      deltaCents:
        afterCents !== null && beforeCents !== null
          ? (BigInt(afterCents) - BigInt(beforeCents)).toString()
          : null,
    }
  })
  return {
    status: 'ok',
    baselineCapturedAt: result.baselineCapturedAt,
    windowCovered: result.windowCovered,
    counts: { added: added.length, changed: changed.length, removed: removed.length },
    highlights: [
      ...changes.sort(rank),
      ...added.map((row) => rowHighlight('added', row)).sort(rank),
      ...removed.map((row) => rowHighlight('removed', row)).sort(rank),
    ].slice(0, 3),
  }
}

export const composeBrief = (input: ComposeBriefInput): Brief => {
  const unread = input.inbox.filter((item) => !item.read)
  const items = unread
    .sort((a, b) => b.receivedAt - a.receivedAt || compareId(a.id, b.id))
    .slice(0, 3)
    .map(({ id, title, source, receivedAt }) => ({ id, title, source, receivedAt }))
  return {
    generatedAt: input.now,
    ...(input.sample ? { sample: true } : {}),
    workbook: workbookSection(input),
    inbox: { unreadCount: unread.length, items },
    ...(input.commitment ? { commitment: input.commitment } : {}),
    ...(input.digest ? { digest: input.digest } : {}),
  }
}
