import { type FormEvent, type JSX, useEffect, useId, useRef, useSyncExternalStore } from 'react'
import { type Proposal, proposalSchema } from '../../shared/action'
import { askEventSchema } from '../../shared/ask'
import type { IpcError } from '../../shared/ipc-contract'
import { AiKeyPrompt } from './ai-key-prompt'
import { AskApprovalCard, type CardState } from './ask-approval-card'
import { StarterQuestions, useStarterQuestions } from './ask-starters'
import { BUTTON } from './control-styles'
import type { FaceScope } from './face/store'
import { useFaceWait } from './face/useFaceWait'
import { recordOnboardingEvent } from './onboarding-events'
import type { SettingsFocusTarget } from './settings-focus'
import { Tooltip } from './tooltip'

type AnswerState = 'streaming' | 'complete' | 'failed' | 'cancelled'
interface Answer {
  id: string
  question: string
  text: string
  state: AnswerState
  sources?: { name: string }[]
  error?: IpcError
  /** A Retry was already started from this failure, so it is offered once. */
  retried?: boolean
}
interface Request {
  seq: number
  off: () => void
  terminal: boolean
  watchdog?: ReturnType<typeof setTimeout>
  grace?: ReturnType<typeof setTimeout>
  cancelTimer?: ReturnType<typeof setTimeout>
}
const transportError: IpcError = { code: 'INTERNAL', message: 'The main process did not respond.' }

const FIELD =
  'w-full rounded-[var(--r-field)] border border-[var(--muted)] bg-[var(--surface)] px-3.5 py-2.5 text-sm text-[var(--text)] transition-colors motion-reduce:transition-none placeholder:text-[var(--muted)] focus:border-[var(--focus)]'
const MEASURE = 'max-w-[620px]'
const QUESTION_TEXT = 'm-0 break-words text-sm font-semibold text-[var(--text)]'
const ANSWER_TEXT = 'm-0 break-words text-sm text-[var(--text-2)]'

/** A control's accessible name stays useful without carrying a 32 KB question. */
const shortQuestion = (question: string): string =>
  question.length > 60 ? `${question.slice(0, 57)}…` : question

/** Renderer-lifetime conversation. Requests are disposed when the owning view leaves. */
export function createConversationStore() {
  let answers: Answer[] = []
  let draft = ''
  // The question a failure put in the composer and the user has not touched since.
  let restoredDraft: string | null = null
  let proposal: Proposal | null = null
  let stopProposal: (() => void) | null = null
  let streamedOnce = false
  // Terminal card outcomes live here, not in the card, so a consumed proposal
  // still shows its outcome after the view remounts and never re-offers buttons.
  let cardStates: Record<string, CardState> = {}
  const requests = new Map<string, Request>()
  const subscribers = new Set<() => void>()
  const notify = (): void => {
    for (const listener of subscribers) listener()
  }
  const update = (id: string, change: Partial<Answer>): void => {
    answers = answers.map((a) => (a.id === id ? { ...a, ...change } : a))
    notify()
  }
  const bestCancel = (id: string): void => {
    void window.desk.cancelAsk({ requestId: id }).catch(() => {})
  }
  const arm = (id: string): void => {
    const request = requests.get(id)
    if (!request || request.terminal) return
    clearTimeout(request.watchdog)
    request.watchdog = setTimeout(() => {
      finish(id, 'failed', transportError)
      bestCancel(id)
    }, 30_000)
  }
  const advance = (): void => {
    const next = answers.find((a) => a.state === 'streaming')
    if (next) arm(next.id)
  }
  const finish = (
    id: string,
    state: Exclude<AnswerState, 'streaming'>,
    error?: IpcError,
    sources?: { name: string }[],
  ): void => {
    const request = requests.get(id)
    if (!request || request.terminal) return
    request.terminal = true
    clearTimeout(request.watchdog)
    clearTimeout(request.grace)
    clearTimeout(request.cancelTimer)
    request.off()
    // A failure hands the question back, but never over text the user has begun typing.
    const answer = answers.find((a) => a.id === id)
    if (state === 'failed' && answer && draft === '') {
      draft = answer.question
      restoredDraft = answer.question
    }
    update(id, { state, ...(error ? { error } : {}), ...(sources ? { sources } : {}) })
    advance()
  }
  const submit = (question: string): void => {
    const id = crypto.randomUUID()
    const request: Request = { seq: 0, terminal: false, off: () => {} }
    requests.set(id, request)
    const wasEmpty = !answers.some((a) => a.state === 'streaming')
    answers = [...answers, { id, question, text: '', state: 'streaming' }]
    notify()
    recordOnboardingEvent('first_ask_sent')
    request.off = window.desk.onAskEvent((raw) => {
      if (
        request.terminal ||
        !raw ||
        typeof raw !== 'object' ||
        !('requestId' in raw) ||
        raw.requestId !== id
      )
        return
      const parsed = askEventSchema.safeParse(raw)
      if (!parsed.success || parsed.data.seq !== request.seq) {
        finish(id, 'failed', transportError)
        bestCancel(id)
        return
      }
      request.seq++
      if (request.watchdog) arm(id)
      const event = parsed.data
      if (event.type === 'chunk') {
        if (!streamedOnce) {
          streamedOnce = true
          recordOnboardingEvent('first_ask_streamed')
        }
        const answer = answers.find((a) => a.id === id)
        if (answer) update(id, { text: answer.text + event.text })
      } else if (event.reason === 'complete') finish(id, 'complete', undefined, event.sources)
      else if (event.reason === 'cancelled') finish(id, 'cancelled')
      else finish(id, 'failed', event.error)
    })
    if (wasEmpty) arm(id)
    try {
      void window.desk
        .startAsk({ requestId: id, question })
        .then((result) => {
          if (request.terminal) return
          if (!result.ok) finish(id, 'failed', result.error)
          else request.grace = setTimeout(() => finish(id, 'failed', transportError), 1000)
        })
        .catch(() => finish(id, 'failed', transportError))
    } catch {
      finish(id, 'failed', transportError)
    }
  }
  return {
    subscribe(listener: () => void) {
      subscribers.add(listener)
      return () => subscribers.delete(listener)
    },
    snapshot: () => answers,
    draft: () => draft,
    setDraft(value: string) {
      if (value === draft) return
      draft = value
      restoredDraft = null
      notify()
    },
    proposal: () => proposal,
    cardState: (proposalId: string): CardState => cardStates[proposalId] ?? 'idle',
    setCardState(proposalId: string, state: CardState): void {
      cardStates = { ...cardStates, [proposalId]: state }
      // A saved draft is an approval too: the local effect happened even when
      // the mail app did not open.
      if (state === 'executed' || state === 'saved') recordOnboardingEvent('first_approval')
      if (state === 'dismissed') recordOnboardingEvent('first_dismissal')
      notify()
    },
    /** Keeps the proposal subscription alive for the store's owner (the app window). */
    start() {
      if (stopProposal) return
      const subscribe = window.desk?.onActionProposed
      if (!subscribe) return
      stopProposal = subscribe((event) => {
        const parsed = proposalSchema.safeParse(event)
        if (!parsed.success) return
        proposal = parsed.data
        recordOnboardingEvent('first_proposal')
        notify()
      })
    },
    stop() {
      stopProposal?.()
      stopProposal = null
    },
    submit,
    /** Resubmits a failed question; the failed answer keeps its partial text as history. */
    retry(id: string) {
      const answer = answers.find((a) => a.id === id)
      if (answer?.state !== 'failed' || answer.retried) return
      // Consume an untouched restored draft, whichever failure restored it, so a
      // retry of a queued answer cannot leave an older question to be submitted twice.
      if (draft === restoredDraft) {
        draft = ''
        restoredDraft = null
      }
      update(id, { retried: true })
      submit(answer.question)
    },
    cancel(id: string) {
      const request = requests.get(id)
      if (!request || request.terminal || request.cancelTimer) return
      const local = (): void => {
        if (!request.terminal) {
          finish(id, 'cancelled')
          bestCancel(id)
        }
      }
      request.cancelTimer = setTimeout(local, 1000)
      try {
        void window.desk
          .cancelAsk({ requestId: id })
          .then((result) => {
            if (!result.ok) local()
          })
          .catch(local)
      } catch {
        local()
      }
    },
    dispose() {
      for (const answer of answers)
        if (answer.state === 'streaming') {
          finish(answer.id, 'cancelled')
          bestCancel(answer.id)
        }
    },
  }
}
export type ConversationStore = ReturnType<typeof createConversationStore>

export function AskView({
  store,
  onOpenSettings,
  faceScope,
}: {
  store?: ConversationStore
  onOpenSettings?: ((focus: SettingsFocusTarget) => void) | undefined
  faceScope?: FaceScope | undefined
} = {}): JSX.Element {
  const own = useRef<ConversationStore | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const inputId = useId()
  if (!own.current) own.current = createConversationStore()
  const conversation = store ?? own.current
  const answers = useSyncExternalStore(conversation.subscribe, conversation.snapshot)
  const proposal = useSyncExternalStore(conversation.subscribe, conversation.proposal)
  const cardState = useSyncExternalStore(conversation.subscribe, () =>
    conversation.cardState(proposal?.proposalId ?? ''),
  )
  const question = useSyncExternalStore(conversation.subscribe, conversation.draft)
  const active = answers.some((a) => a.state === 'streaming')
  const last = answers.at(-1)
  // Starters are for the first question: they disappear once one is typed or sent.
  const starters = useStarterQuestions(answers.length === 0 && question === '')
  useFaceWait(useId(), {
    active,
    label: 'Answering your question',
    mood: 'working',
    quiet: last?.state === 'failed' || last?.state === 'cancelled',
    ...(faceScope ? { scope: faceScope } : {}),
  })
  useEffect(() => {
    conversation.start()
    return () => {
      if (store) return
      conversation.stop()
      conversation.dispose()
    }
  }, [conversation, store])
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    const trimmed = question.trim()
    if (!trimmed || trimmed.length > 32 * 1024) return
    conversation.setDraft('')
    conversation.submit(trimmed)
  }
  return (
    <section aria-label="Conversation" className={MEASURE}>
      <p role="status" aria-live="polite" className="sr-only">
        {active ? 'Answering your question.' : last ? `Answer ${last.state}.` : ''}
      </p>
      {answers.map((answer, index) => {
        const truncated = answer.error?.message === 'The answer was truncated.'
        const canRetry =
          answer.state === 'failed' &&
          !answer.retried &&
          answer.error?.code !== 'MODEL_NOT_CONFIGURED' &&
          answer.error?.code !== 'MODEL_UNAUTHORIZED' &&
          answers.findLastIndex((a) => a.question === answer.question) === index
        return (
          <div
            key={answer.id}
            className="flex flex-col gap-2 border-b border-[var(--rule)] py-4 last:border-b-0"
          >
            <p className={QUESTION_TEXT}>{answer.question}</p>
            <div
              data-answer-state={answer.state}
              data-error-code={answer.error?.code}
              className="flex flex-col items-start gap-2"
            >
              {answer.text ? <p className={ANSWER_TEXT}>{answer.text}</p> : null}
              {answer.state === 'complete' ? (
                <section className="flex flex-col gap-1">
                  <h3 className="m-0 text-xs font-semibold tracking-[0.08em] text-[var(--muted)] uppercase">
                    Sources
                  </h3>
                  {answer.sources?.length ? (
                    <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-[var(--text-2)]">
                      {answer.sources.map((source, sourceIndex) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: The completed list never changes and names can repeat.
                        <li key={sourceIndex}>{source.name}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="m-0 text-sm text-[var(--muted)]">No sources read.</p>
                  )}
                </section>
              ) : null}
              {answer.state === 'failed' || answer.state === 'cancelled' ? (
                <p className="m-0 text-xs text-[var(--muted)]">
                  Incomplete{truncated ? ' — Truncated' : ''}
                </p>
              ) : null}
              {answer.state === 'complete' &&
              proposal &&
              proposal.requestId === answer.id &&
              answer.id === last?.id ? (
                <AskApprovalCard
                  proposal={proposal}
                  state={cardState}
                  onStateChange={(state) => conversation.setCardState(proposal.proposalId, state)}
                />
              ) : null}
              {answer.error && answer.error.code !== 'MODEL_NOT_CONFIGURED' && !truncated ? (
                <p className="m-0 text-sm text-[var(--bad)]">{answer.error.message}</p>
              ) : null}
              {answer.state === 'failed' && answer.error?.code === 'MODEL_NOT_CONFIGURED' ? (
                <AiKeyPrompt
                  message={answer.error.message}
                  code={answer.error.code}
                  onOpenSettings={onOpenSettings}
                />
              ) : null}
              {answer.state === 'failed' && answer.error?.code === 'MODEL_NOT_CONFIGURED' ? (
                <p data-blocked="true" className="m-0 text-sm text-[var(--muted)]">
                  The call was blocked; nothing was sent.
                </p>
              ) : null}
              {canRetry || answer.state === 'streaming' ? (
                <div className="flex flex-wrap items-center gap-2">
                  {canRetry ? (
                    <button
                      type="button"
                      className={BUTTON}
                      aria-label={`Retry answer ${index + 1}: ${shortQuestion(answer.question)}`}
                      onClick={() => conversation.retry(answer.id)}
                    >
                      Retry
                    </button>
                  ) : null}
                  {answer.state === 'streaming' ? (
                    <button
                      type="button"
                      className={BUTTON}
                      aria-label={`Cancel answer ${index + 1}: ${shortQuestion(answer.question)}`}
                      onClick={() => conversation.cancel(answer.id)}
                    >
                      Cancel
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        )
      })}
      <StarterQuestions
        starters={starters}
        onPick={(starter) => {
          // A double click must not queue the same question twice.
          if (conversation.snapshot().length > 0) return
          conversation.setDraft('')
          conversation.submit(starter)
          // The starter disappears once sent; keep the keyboard user in the composer.
          inputRef.current?.focus()
        }}
      />
      <form onSubmit={submit} className={`mt-4 flex flex-col gap-2 ${MEASURE}`}>
        <label
          htmlFor={inputId}
          className="text-xs font-semibold tracking-[0.08em] text-[var(--muted)] uppercase"
        >
          Ask a question
        </label>
        <input
          id={inputId}
          ref={inputRef}
          data-ask-question
          className={FIELD}
          placeholder="What would you like to know?"
          value={question}
          onChange={(event) => conversation.setDraft(event.target.value)}
          maxLength={32 * 1024}
        />
        <Tooltip
          content="Ask Nexuus (Ctrl+K / Cmd+K)"
          side="bottom"
          align="start"
          className="self-start"
        >
          <button type="submit" className={BUTTON}>
            Ask
          </button>
        </Tooltip>
      </form>
    </section>
  )
}
