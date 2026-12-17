import { randomUUID } from 'node:crypto'
import {
  type FollowThroughEntryResult,
  type FollowThroughMode,
  type FollowThroughRequest,
  type FollowThroughResult,
  type FollowThroughView,
  reviewLink,
} from '../../shared/follow-through'
import type { IpcErrorCode } from '../../shared/ipc-contract'
import type { DatabaseHandle } from '../database/database'
import type { CalendarReviewSnapshot } from './follow-through-calendar'
import {
  canWaitFor,
  choiceFor,
  decide,
  learningFor,
  liveObservations,
  observedChoice,
  reviewFor,
  sameLink,
  sampleCalendar,
  seedFollowThrough,
} from './follow-through-decision'
import {
  createFollowThroughStore,
  FOLLOW_THROUGH_CAP,
  type FollowThroughState,
  type StoredFollowThroughItem,
} from './follow-through-store'

type Change = Exclude<FollowThroughRequest, { kind: 'read' }>
type WorkChange = Extract<Change, { kind: 'wait-for-review' | 'draft-now' }>
type CalendarRead = (now: number) => Promise<CalendarReviewSnapshot>
type Guard = () => 'UNTRUSTED_SENDER' | 'LOCKED' | null
const unavailable: CalendarReviewSnapshot = { state: 'unavailable', occurrences: [] }

class Refused extends Error {
  constructor(
    readonly code: IpcErrorCode,
    message: string,
  ) {
    super(message)
  }
}
const changed = () =>
  new Refused('FOLLOW_THROUGH_CHANGED', 'This work changed. Refresh before trying again.')
const linkRequired = () =>
  new Refused(
    'FOLLOW_THROUGH_CALENDAR',
    'Choose a current review that starts before this confirmation is due.',
  )
const scopedFailure = (code: 'LOCKED' | 'UNTRUSTED_SENDER') =>
  new Refused(
    code,
    code === 'LOCKED'
      ? 'Unlock and reopen Follow-through to continue.'
      : 'Open this work again from your Desk.',
  )

const available = (calendar: CalendarReviewSnapshot, now: number) =>
  calendar.state !== 'ready'
    ? []
    : calendar.occurrences
        .filter(
          ({ link }) =>
            link.startsAt > now &&
            reviewLink.safeParse(link).success &&
            reviewFor(link, calendar, now).status === 'current',
        )
        .slice(0, 30)

const viewOf = (
  mode: FollowThroughMode,
  state: FollowThroughState,
  calendar: CalendarReviewSnapshot,
  now: number,
): FollowThroughView => {
  const projects = state.projects.map(({ id, name, review }) => ({
    id,
    name,
    review: reviewFor(review, calendar, now),
    learning: learningFor(state, id, now),
  }))
  return {
    mode,
    revision: state.revision,
    checkedAt: now,
    calendar: calendar.state,
    learningEnabled: state.learningEnabled,
    choices: available(calendar, now).map(choiceFor),
    projects,
    items: state.items.map((item) => {
      const project = projects.find(({ id }) => id === item.projectId)
      const linked = project?.review ?? { status: 'unlinked' as const }
      const evidence =
        item.handling.kind === 'deferred' ? reviewFor(item.handling.review, calendar, now) : linked
      return {
        id: item.id,
        projectId: item.projectId,
        kind: item.kind,
        confirmation: item.confirmation,
        dueAt: item.dueAt,
        closedAt: item.closedAt,
        review: evidence,
        handling: item.closedAt === null ? item.handling.kind : 'closed',
        decision: decide(item, project?.learning.status === 'learned', evidence, now),
        canWait: canWaitFor(item, linked, now),
      }
    }),
  }
}

/** Observations are admitted only in the same transaction as a real work action. */
const changeWork = (
  request: WorkChange,
  state: FollowThroughState,
  calendar: CalendarReviewSnapshot,
  now: number,
): FollowThroughState => {
  const item = state.items.find(({ id, closedAt }) => id === request.itemId && closedAt === null)
  const project = state.projects.find(({ id }) => id === item?.projectId)
  if (!item || !project) throw changed()
  const link = project.review
  const canWait = canWaitFor(item, reviewFor(link, calendar, now), now)
  const waiting = request.kind === 'wait-for-review'
  let handling: StoredFollowThroughItem['handling']
  if (waiting) {
    if (!link || !canWait) throw linkRequired()
    if (item.handling.kind === 'deferred' && sameLink(item.handling.review, link)) return state
    handling = { kind: 'deferred', review: link }
  } else {
    if (item.handling.kind === 'drafted') return state
    handling = { kind: 'drafted' }
  }
  const prior = liveObservations(state, now)
  // A learned Wait is already a suggested choice; accepting it cannot train
  // itself. An explicit contrary Draft can suspend adaptation for the scope.
  const baselineChoice =
    !waiting ||
    (learningFor(state, item.projectId, now).status !== 'learned' &&
      !prior.some(({ itemId, choice }) => itemId === item.id && choice === 'draft'))
  const occurrence =
    link && canWait
      ? calendar.occurrences.find(({ link: candidate }) => sameLink(candidate, link))
      : undefined
  const observation =
    state.learningEnabled && occurrence && baselineChoice
      ? observedChoice(item.id, occurrence, state.learningSalt, waiting ? 'wait' : 'draft', now)
      : null
  return {
    ...state,
    items: state.items.map((entry) => (entry.id === item.id ? { ...entry, handling } : entry)),
    observations: observation
      ? [...prior.filter(({ itemId }) => itemId !== item.id), observation]
      : prior,
  }
}

function changeState(
  request: Change,
  state: FollowThroughState,
  calendar: CalendarReviewSnapshot,
  now: number,
): FollowThroughState {
  const full = () =>
    new Refused('FOLLOW_THROUGH_LIMIT', 'This experiment reached its local record limit.')
  switch (request.kind) {
    case 'start-sample':
      if (state.revision !== null) throw changed()
      return seedFollowThrough(state, now)
    case 'add-project':
      if (state.projects.length >= FOLLOW_THROUGH_CAP.projects) throw full()
      if (state.projects.some(({ name }) => name.toLowerCase() === request.name.toLowerCase()))
        throw new Refused('FOLLOW_THROUGH_CHANGED', 'Use a distinct name for each project.')
      return {
        ...state,
        projects: [...state.projects, { id: randomUUID(), name: request.name, review: null }],
      }
    case 'add-item':
      if (state.items.length >= FOLLOW_THROUGH_CAP.items) throw full()
      if (!state.projects.some(({ id }) => id === request.projectId)) throw changed()
      return {
        ...state,
        items: [
          ...state.items,
          {
            id: randomUUID(),
            kind: 'external-confirmation',
            projectId: request.projectId,
            confirmation: request.confirmation,
            dueAt: request.dueAt,
            closedAt: null,
            handling: { kind: 'open' },
          },
        ],
      }
    case 'close-item':
      if (!state.items.some(({ id, closedAt }) => id === request.itemId && closedAt === null))
        throw changed()
      return {
        ...state,
        items: state.items.map((item) =>
          item.id === request.itemId ? { ...item, closedAt: now } : item,
        ),
      }
    case 'link-review': {
      if (!state.projects.some(({ id }) => id === request.projectId)) throw changed()
      const match = available(calendar, now).find(
        (entry) => choiceFor(entry).id === request.occurrence,
      )
      if (!match) throw linkRequired()
      return {
        ...state,
        projects: state.projects.map((project) =>
          project.id === request.projectId ? { ...project, review: match.link } : project,
        ),
      }
    }
    case 'wait-for-review':
    case 'draft-now':
      return changeWork(request, state, calendar, now)
    case 'undo-learning': {
      if (!state.projects.some(({ id }) => id === request.projectId)) throw changed()
      const ids = new Set(
        state.items.filter(({ projectId }) => projectId === request.projectId).map(({ id }) => id),
      )
      return { ...state, observations: state.observations.filter(({ itemId }) => !ids.has(itemId)) }
    }
    case 'set-learning':
      return state.learningEnabled === request.enabled
        ? state
        : {
            ...state,
            learningEnabled: request.enabled,
            observations: [],
            learningSalt: randomUUID(),
          }
    case 'forget-learning':
      return { ...state, observations: [], learningSalt: randomUUID() }
  }
}

const isControl = (kind: FollowThroughRequest['kind']): boolean =>
  kind === 'undo-learning' || kind === 'set-learning' || kind === 'forget-learning'

/** Explicit local work requests only. No background job, provider, backfill or outbound action. */
export const createFollowThroughService = ({
  database,
  readCalendar,
  clock = Date.now,
}: {
  database: DatabaseHandle
  readCalendar: CalendarRead
  clock?: () => number
}) => {
  const store = createFollowThroughStore(database)
  let epoch = 0
  let retiredAs: 'LOCKED' | 'UNTRUSTED_SENDER' = 'UNTRUSTED_SENDER'
  const loadCalendar = async (
    mode: FollowThroughMode,
    state: FollowThroughState,
  ): Promise<CalendarReviewSnapshot> => {
    if (mode === 'sample')
      return state.seededAt === null ? unavailable : sampleCalendar(state.seededAt)
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      const result = await Promise.race([
        readCalendar(clock()),
        new Promise<CalendarReviewSnapshot>((resolve) => {
          timeout = setTimeout(() => resolve(unavailable), 2500)
        }),
      ])
      return { ...result, occurrences: result.occurrences.filter(({ sample }) => !sample) }
    } catch {
      return unavailable
    } finally {
      if (timeout) clearTimeout(timeout)
    }
  }
  return {
    entry(): FollowThroughEntryResult {
      try {
        const personal = store.read('personal')
        return {
          ok: true,
          data: {
            hasPersonalProjects: personal.projects.length > 0,
            openConfirmations: personal.items.filter(({ closedAt }) => closedAt === null).length,
            hasSample: store.read('sample').seededAt !== null,
          },
        }
      } catch {
        return {
          ok: false,
          error: {
            code: 'FOLLOW_THROUGH_UNAVAILABLE',
            message: 'Follow-through is not available on this desk.',
          },
        }
      }
    },
    retire(code: 'LOCKED' | 'UNTRUSTED_SENDER' = 'UNTRUSTED_SENDER') {
      retiredAs = code
      epoch++
    },
    async run(
      request: FollowThroughRequest,
      guard: Guard = () => null,
    ): Promise<FollowThroughResult> {
      try {
        const started = epoch
        const checkScope = () => {
          const denial = guard()
          if (denial) throw scopedFailure(denial)
          if (epoch !== started) throw scopedFailure(retiredAs)
        }
        checkScope()
        const before = store.read(request.mode)
        if (request.kind !== 'read' && request.revision !== before.revision) throw changed()
        // Commit clear/disable/Undo before awaiting anything. In-flight work
        // cannot observe under the old revision after the owner's decision.
        if (request.kind !== 'read' && isControl(request.kind)) {
          const next = changeState(request, before, unavailable, clock())
          if (request.mode === 'sample' && next.seededAt === null) throw changed()
          const written = next === before ? before : store.write(request.mode, before, next)
          if (!written) throw changed()
          const calendar = await loadCalendar(request.mode, written)
          checkScope()
          if (store.read(request.mode).revision !== written.revision) throw changed()
          return { ok: true, data: { view: viewOf(request.mode, written, calendar, clock()) } }
        }
        const calendar = await loadCalendar(request.mode, before)
        checkScope()
        const now = clock()
        if (store.read(request.mode).revision !== before.revision) throw changed()
        if (request.kind === 'read')
          return { ok: true, data: { view: viewOf(request.mode, before, calendar, now) } }
        const next = changeState(request, before, calendar, now)
        if (request.mode === 'sample' && next.seededAt === null) throw changed()
        const written = next === before ? before : store.write(request.mode, before, next)
        if (!written) throw changed()
        const evidence = written.seededAt === null ? calendar : sampleCalendar(written.seededAt)
        return { ok: true, data: { view: viewOf(request.mode, written, evidence, now) } }
      } catch (error) {
        return {
          ok: false,
          error:
            error instanceof Refused
              ? { code: error.code, message: error.message }
              : {
                  code: 'FOLLOW_THROUGH_UNAVAILABLE',
                  message: 'Follow-through data could not be opened or saved.',
                },
        }
      }
    },
  }
}
export type FollowThroughService = ReturnType<typeof createFollowThroughService>
