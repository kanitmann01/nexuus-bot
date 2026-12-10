import type { Brief } from '../../shared/brief'
import type { InboxItem } from '../../shared/ipc-contract'
import type { WorkbookDeltaResult, WorkbookRow } from '../../shared/workbook'
import { WorkbookDeltaError, type WorkbookDeltaErrorCode } from '../workbook/workbook-delta-service'
import { workbookPath } from '../workbook/workbook-files'

export interface ComposeBriefInput {
  workbook: { ok: true; result: WorkbookDeltaResult } | { ok: false; code: WorkbookDeltaErrorCode }
  inbox: readonly InboxItem[]
  dataSourcePath: string
  /** The desk is showing labelled sample data instead of the user's workbook. */
  sample?: boolean
  now: number
}

export const captureWorkbook = async (
  read: () => WorkbookDeltaResult | Promise<WorkbookDeltaResult>,
): Promise<ComposeBriefInput['workbook']> => {
  try {
    return { ok: true, result: await read() }
  } catch (error) {
    if (error instanceof WorkbookDeltaError) return { ok: false, code: error.code }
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

/** Read the inbox, naming a store failure so the IPC layer can report it. */
export const captureInbox = (read: () => readonly InboxItem[]): readonly InboxItem[] => {
  try {
    return read()
  } catch (error) {
    throw new InboxUnavailableError(error)
  }
}

type Highlight = Extract<Brief['workbook'], { status: 'ok' }>['highlights'][number]

const compareId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const magnitude = (value: string): bigint => {
  const n = BigInt(value)
  return n < 0n ? -n : n
}
const rank = (a: Highlight, b: Highlight): number => {
  const aMagnitude = magnitude(a.deltaCents ?? a.amountCents)
  const bMagnitude = magnitude(b.deltaCents ?? b.amountCents)
  return aMagnitude > bMagnitude ? -1 : aMagnitude < bMagnitude ? 1 : compareId(a.id, b.id)
}
const rowHighlight = (kind: 'added' | 'removed', row: WorkbookRow): Highlight => ({
  kind,
  id: row.id,
  text: row.text,
  amountCents: row.amountCents,
  deltaCents: null,
})

const workbookSection = (input: ComposeBriefInput): Brief['workbook'] => {
  if (!input.workbook.ok) {
    const expectedPath = workbookPath(input.dataSourcePath)
    return input.workbook.code === 'invalid_csv' ||
      input.workbook.code === 'file_too_large' ||
      input.workbook.code === 'worker_failed'
      ? { status: 'invalid', expectedPath }
      : { status: 'missing', reason: input.workbook.code, expectedPath }
  }
  const { result } = input.workbook
  if (result.status === 'no-baseline') return { status: 'no-baseline' }
  if (result.baselineCapturedAt === null) throw new Error('Workbook baseline missing')
  const { added, changed, removed } = result.delta
  const changes: Highlight[] = changed.map(({ before, after }) => ({
    kind: 'changed',
    id: after.id,
    text: after.text,
    amountCents: after.amountCents,
    deltaCents: (BigInt(after.amountCents) - BigInt(before.amountCents)).toString(),
  }))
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
  }
}
