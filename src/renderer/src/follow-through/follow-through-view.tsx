import { type JSX, useCallback, useEffect, useRef, useState } from 'react'
import type {
  FollowThroughMode,
  FollowThroughRequest,
  FollowThroughView,
} from '../../../shared/follow-through'
import { BUTTON } from '../control-styles'
import { DecisionWorkspace, LearningControls } from './decision-workspace'
import { ConfirmationForm, ProjectForm, ReviewPicker } from './follow-through-forms'
import {
  CAPTION,
  DecisionBadge,
  fictionalReviewsEnded,
  instant,
  PANEL,
  PRIMARY,
} from './follow-through-ui'

export function FollowThroughEntry({ open }: { open: () => void }): JSX.Element {
  return (
    <section
      aria-labelledby="follow-through-roster"
      className={`${PANEL} border-[var(--rule-strong)]`}
    >
      <p className="m-0 text-xs font-semibold uppercase tracking-wide text-[var(--accent-text)]">
        Local experiment
      </p>
      <div>
        <h2 className="m-0 text-2xl font-semibold" id="follow-through-roster">
          Follow-through Agent
        </h2>
        <p className={`mt-2 text-sm leading-relaxed text-[var(--muted)]`}>
          Decide whether to draft a nudge now or wait for a linked project review. Nothing is sent.
        </p>
      </div>
      <button
        type="button"
        id="open-follow-through"
        className={`${PRIMARY} justify-self-start`}
        onClick={open}
      >
        Open Follow-through Agent
      </button>
    </section>
  )
}

function useFollowThroughView(initialMode: FollowThroughMode) {
  const [view, setView] = useState<FollowThroughView>()
  const [busy, setBusy] = useState(true)
  const [problem, setProblem] = useState('')
  const [notice, setNotice] = useState('')
  // Navigation invalidates previous success copy, not a failed verification.
  const clearNotice = () => setNotice('')
  const generation = useRef(0)
  const running = useRef(false)
  const request = useCallback(
    async (
      input: FollowThroughRequest,
      success = '',
      createSampleIfEmpty = false,
    ): Promise<FollowThroughView | undefined> => {
      if (running.current) return
      running.current = true
      const id = ++generation.current
      setBusy(true)
      setProblem('')
      setNotice('')
      try {
        let result = await window.desk.followThrough(input)
        if (generation.current !== id) return
        if (
          createSampleIfEmpty &&
          result.ok &&
          result.data.view.mode === 'sample' &&
          result.data.view.revision === null
        )
          result = await window.desk.followThrough({
            kind: 'start-sample',
            mode: 'sample',
            revision: null,
          })
        if (generation.current !== id) return
        if (!result.ok) {
          setProblem(result.error.message)
          return
        }
        setView(result.data.view)
        setNotice(success)
        return result.data.view
      } catch {
        if (generation.current === id)
          setProblem('Follow-through is unavailable. Try checking again.')
      } finally {
        if (generation.current === id) {
          running.current = false
          setBusy(false)
        }
      }
    },
    [],
  )
  useEffect(() => {
    void request({ kind: 'read', mode: initialMode })
    return () => {
      generation.current++
      running.current = false
    }
  }, [initialMode, request])
  return {
    view,
    busy,
    problem,
    notice,
    clearNotice,
    request,
  }
}

function useReviewClock(view: FollowThroughView | undefined): number {
  const [elapsed, setElapsed] = useState(Date.now)
  useEffect(() => {
    const now = Date.now()
    setElapsed(now)
    const upcoming =
      view?.items.flatMap(({ decision }) => (decision.state === 'wait' ? [decision.until] : [])) ??
      []
    const timers = [...new Set(upcoming)]
      .filter((end) => end > now)
      .map((end) => window.setTimeout(() => setElapsed(Date.now()), end - now))
    return () => {
      for (const timer of timers) window.clearTimeout(timer)
    }
  }, [view])
  return elapsed
}

export function FollowThroughViewScreen({
  onBack,
  backLabel = 'Back to agents',
  initialMode = 'personal',
  reviewOpenOnArrival = false,
  openCalendar,
}: {
  onBack: () => void
  backLabel?: 'Back to Desk' | 'Back to agents'
  initialMode?: FollowThroughMode
  reviewOpenOnArrival?: boolean
  openCalendar?: (() => void) | undefined
}): JSX.Element {
  const { view, busy, problem, notice, clearNotice, request } = useFollowThroughView(initialMode)
  const [projectId, setProjectId] = useState<string>()
  const selectionInitialized = useRef(false)
  const [itemId, setItemId] = useState<string>()
  const [focusDraftId, setFocusDraftId] = useState<string>()
  const [focusDecision, setFocusDecision] = useState(initialMode === 'sample')
  const heading = useRef<HTMLHeadingElement>(null)
  const decisionHeading = useRef<HTMLHeadingElement>(null)
  const focusMessage = useCallback((node: HTMLParagraphElement | null) => node?.focus(), [])
  const checkClock = useReviewClock(view)
  const expired = view?.items.some(
    ({ decision }) => decision.state === 'wait' && decision.until <= checkClock,
  )
  useEffect(() => heading.current?.focus(), [])

  const mode = view?.mode ?? initialMode
  useEffect(() => {
    if (!view || selectionInitialized.current) return
    selectionInitialized.current = true
    if (!reviewOpenOnArrival || view.mode !== 'personal') return
    // Use the same open criterion as the Desk count. Keep this an initial
    // selection only so a refresh, receipt, or manual selection never jumps.
    const initialProject = view.projects.find(({ id }) =>
      view.items.some(({ projectId, closedAt }) => projectId === id && closedAt === null),
    )
    if (initialProject) setProjectId(initialProject.id)
  }, [reviewOpenOnArrival, view])
  const project = view?.projects.find(({ id }) => id === projectId) ?? view?.projects[0]
  const items = view?.items.filter((entry) => entry.projectId === project?.id) ?? []
  const item =
    items.find(({ id }) => id === itemId) ??
    items.find(({ closedAt }) => closedAt === null) ??
    items[0]
  useEffect(() => {
    if (focusDecision && item) {
      decisionHeading.current?.focus()
      setFocusDecision(false)
    }
  }, [focusDecision, item])
  const refresh = () =>
    void request({ kind: 'read', mode }, 'Follow-through checked against current local evidence.')
  const openSample = () =>
    void request({ kind: 'read', mode: 'sample' }, '', true).then((sample) => {
      if (sample) setFocusDecision(true)
    })
  const openPersonal = () =>
    void request({ kind: 'read', mode: 'personal' }, 'Opened your personal projects.')
  const identity = { mode, revision: view?.revision ?? null }
  return (
    <section aria-labelledby="follow-through-title" className="grid min-w-0 max-w-[76rem] gap-4">
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <p className="m-0 text-xs font-semibold uppercase tracking-wide text-[var(--accent-text)]">
            Projects · Local experiment
          </p>
          <h2
            ref={heading}
            id="follow-through-title"
            tabIndex={-1}
            className="mt-1 mb-2 text-2xl font-semibold"
          >
            Follow-through Agent
          </h2>
          <p className={CAPTION}>
            Track confirmations with a real due time. Link a project review yourself, then decide
            what to act on and what can wait. Nothing is sent.
          </p>
        </div>
        <button type="button" className={BUTTON} onClick={onBack} disabled={busy}>
          {backLabel}
        </button>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <strong className="rounded-full bg-[var(--surface-3)] px-2.5 py-1.5 text-xs">
          {mode === 'sample' ? 'Fictional sample' : 'Personal projects'}
        </strong>
        {mode === 'personal' ? (
          <button type="button" className={BUTTON} onClick={openSample} disabled={busy}>
            Try a fictional follow-up
          </button>
        ) : (
          <button type="button" className={BUTTON} onClick={openPersonal} disabled={busy}>
            Back to personal projects
          </button>
        )}
        <button type="button" className={BUTTON} onClick={refresh} disabled={busy}>
          Check again
        </button>
        {view ? <span className={CAPTION}>Checked {instant(view.checkedAt)}</span> : null}
      </div>
      {busy ? (
        <p role="status" className={CAPTION}>
          Checking local follow-through…
        </p>
      ) : null}
      {notice ? (
        <p role="status" tabIndex={-1} ref={focusMessage} className={CAPTION}>
          {notice}
        </p>
      ) : null}
      {problem ? (
        <p role="alert" tabIndex={-1} ref={focusMessage} className="m-0 text-sm text-[var(--bad)]">
          {problem}
        </p>
      ) : null}
      {expired ? (
        <p role="status" className={CAPTION}>
          A linked review has started. Check again before waiting.
        </p>
      ) : null}
      {view ? (
        <div className="grid min-w-0 items-start gap-4 min-[880px]:grid-cols-[minmax(11rem,0.43fr)_minmax(0,1fr)]">
          <aside
            aria-label="Projects and confirmations"
            className={`${PANEL} min-[1100px]:sticky min-[1100px]:top-0 min-[1100px]:max-h-[calc(100vh-2rem)] min-[1100px]:overflow-y-auto`}
          >
            <h3 className="m-0 text-base font-semibold">Projects</h3>
            {view.projects.length ? (
              <ul className="m-0 grid list-none gap-1 p-0">
                {view.projects.map((entry) => (
                  <li className="min-w-0" key={entry.id}>
                    <button
                      type="button"
                      className={`${BUTTON} w-full text-left [overflow-wrap:anywhere]`}
                      disabled={busy}
                      aria-pressed={entry.id === project?.id}
                      onClick={() => {
                        clearNotice()
                        setFocusDraftId(undefined)
                        setProjectId(entry.id)
                        setItemId(undefined)
                      }}
                    >
                      {entry.name}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={CAPTION}>
                Add a project to start, or try the fictional sample without connecting anything.
              </p>
            )}
            <ProjectForm
              busy={busy}
              add={async (name) => {
                const next = await request(
                  { ...identity, kind: 'add-project', name },
                  'Project saved locally.',
                )
                if (next) {
                  setProjectId(next.projects.at(-1)?.id)
                  setItemId(undefined)
                }
                return next !== undefined
              }}
            />
            {project ? (
              <>
                <h3 className="m-0 border-t border-[var(--rule)] pt-3 text-base font-semibold">
                  Confirmations
                </h3>
                {items.length ? (
                  <ul className="m-0 grid list-none gap-1 p-0">
                    {items.map((entry) => (
                      <li className="min-w-0" key={entry.id}>
                        <button
                          type="button"
                          className={`${BUTTON} flex w-full items-start justify-between gap-1.5 text-left`}
                          aria-pressed={entry.id === item?.id}
                          disabled={busy}
                          onClick={() => {
                            clearNotice()
                            setFocusDraftId(undefined)
                            setItemId(entry.id)
                          }}
                        >
                          <span className="min-w-0 [overflow-wrap:anywhere]" dir="auto">
                            {entry.confirmation}
                          </span>
                          <DecisionBadge
                            state={
                              entry.decision.state === 'wait' &&
                              (busy || problem || entry.decision.until <= checkClock)
                                ? 'review'
                                : entry.decision.state
                            }
                          />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className={CAPTION}>No confirmations yet. Track one with a due time.</p>
                )}
              </>
            ) : null}
          </aside>
          {project ? (
            <div key={project.id} className="grid min-w-0 gap-4">
              <h2 className="m-0 text-xl font-semibold [overflow-wrap:anywhere]" dir="auto">
                {project.name}
              </h2>
              {item ? (
                <DecisionWorkspace
                  key={item.id}
                  item={item}
                  projectName={project.name}
                  review={item.review}
                  fictionalReviewWindowEnded={fictionalReviewsEnded(view)}
                  learning={project.learning}
                  busy={busy}
                  focusDraft={focusDraftId === item.id}
                  headingRef={decisionHeading}
                  uncertain={
                    busy ||
                    Boolean(problem) ||
                    (item.decision.state === 'wait' && item.decision.until <= checkClock)
                  }
                  onWait={() =>
                    void request(
                      { ...identity, kind: 'wait-for-review', itemId: item.id },
                      'You chose to wait for the linked review. Nothing is scheduled.',
                    )
                  }
                  onDraft={() =>
                    void request({ ...identity, kind: 'draft-now', itemId: item.id }).then(
                      (next) => {
                        if (next) setFocusDraftId(item.id)
                      },
                    )
                  }
                />
              ) : null}
              <LearningControls
                key={mode}
                scope={mode}
                learning={project.learning}
                enabled={view.learningEnabled}
                busy={busy}
                onUndo={() =>
                  void request(
                    { ...identity, kind: 'undo-learning', projectId: project.id },
                    'Undid learning for this project.',
                  )
                }
                onSetting={(enabled) =>
                  void request(
                    { ...identity, kind: 'set-learning', enabled },
                    enabled ? 'Learning is on.' : 'Learning is off.',
                  )
                }
                onForget={() =>
                  void request(
                    { ...identity, kind: 'forget-learning' },
                    'Learning history forgotten. Your projects and confirmations are unchanged.',
                  )
                }
              />
              <ReviewPicker
                view={view}
                project={project}
                busy={busy}
                openCalendar={openCalendar}
                link={async (occurrence) =>
                  Boolean(
                    await request(
                      { ...identity, kind: 'link-review', projectId: project.id, occurrence },
                      'Exact review occurrence linked to this project.',
                    ),
                  )
                }
              />
              <ConfirmationForm
                busy={busy}
                add={async (confirmation, dueAt) => {
                  const next = await request(
                    { ...identity, kind: 'add-item', projectId: project.id, confirmation, dueAt },
                    'Confirmation tracked locally.',
                  )
                  if (next) setItemId(next.items.at(-1)?.id)
                  return next !== undefined
                }}
              />
              {item && item.closedAt === null ? (
                <button
                  type="button"
                  className={`${BUTTON} justify-self-start`}
                  disabled={busy}
                  onClick={() =>
                    void request(
                      { ...identity, kind: 'close-item', itemId: item.id },
                      'Confirmation marked received.',
                    )
                  }
                >
                  Mark confirmation received
                </button>
              ) : null}
            </div>
          ) : (
            <section className={PANEL}>
              <h3 className="m-0 text-base font-semibold">A nudge at the right time</h3>
              <p className={CAPTION}>
                Pick a project, record a confirmation and its deadline, then link a real calendar
                occurrence. Choose to wait or draft for individual confirmations. Nothing is sent.
              </p>
            </section>
          )}
        </div>
      ) : null}
    </section>
  )
}
