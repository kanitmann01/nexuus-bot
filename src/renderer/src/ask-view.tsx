import { type FormEvent, type JSX, useEffect, useId, useRef, useSyncExternalStore } from 'react'
import { type Proposal, proposalSchema } from '../../shared/action'
import { askEventSchema } from '../../shared/ask'
import type { IpcError } from '../../shared/ipc-contract'
import { AiKeyPrompt } from './ai-key-prompt'
import { AskApprovalCard, type CardState } from './ask-approval-card'
import { BUTTON } from './control-styles'
import type { FaceScope } from './face/store'
import { useFaceWait } from './face/useFaceWait'
import type { SettingsFocusTarget } from './settings-focus'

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

/** Renderer-lifetime conversation. Requests are disposed when the owning view leaves. */
export function createConversationStore() {
  let answers: Answer[] = []
  let draft = ''
  let proposal: Proposal | null = null
  let stopProposal: (() => void) | null = null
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
    if (state === 'failed' && answer && draft === '') draft = answer.question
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
      notify()
    },
    proposal: () => proposal,
    cardState: (proposalId: string): CardState => cardStates[proposalId] ?? 'idle',
    setCardState(proposalId: string, state: CardState): void {
      cardStates = { ...cardStates, [proposalId]: state }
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
      if (draft === answer.question) draft = ''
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
    <section aria-label="Conversation">
      <p role="status" aria-live="polite" className="sr-only">
        {active ? 'Answering your question.' : last ? `Answer ${last.state}.` : ''}
      </p>
      {answers.map((answer) => (
        <div key={answer.id}>
          <p>{answer.question}</p>
          <div data-answer-state={answer.state} data-error-code={answer.error?.code}>
            <p>{answer.text}</p>
            {answer.state === 'complete' ? (
              <section>
                <h3>Sources</h3>
                {answer.sources?.length ? (
                  <ul>
                    {answer.sources.map((source, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: The completed list never changes and names can repeat.
                      <li key={index}>{source.name}</li>
                    ))}
                  </ul>
                ) : (
                  <p>No sources read.</p>
                )}
              </section>
            ) : null}
            {answer.state === 'failed' || answer.state === 'cancelled' ? (
              <p>
                Incomplete
                {answer.error?.message === 'The answer was truncated.' ? ' — Truncated' : ''}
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
            {answer.error && answer.error.code !== 'MODEL_NOT_CONFIGURED' ? (
              <p>{answer.error.message}</p>
            ) : null}
            {answer.state === 'failed' && answer.error?.code === 'MODEL_NOT_CONFIGURED' ? (
              <AiKeyPrompt
                message={answer.error.message}
                code={answer.error.code}
                onOpenSettings={onOpenSettings}
              />
            ) : null}
            {answer.state === 'failed' && answer.error?.code === 'MODEL_NOT_CONFIGURED' ? (
              <p data-blocked="true">The call was blocked; nothing was sent.</p>
            ) : null}
            {answer.state === 'failed' &&
            !answer.retried &&
            answer.error?.code !== 'MODEL_NOT_CONFIGURED' ? (
              <button
                type="button"
                className={BUTTON}
                aria-label={`Retry answer to ${answer.question}`}
                onClick={() => conversation.retry(answer.id)}
              >
                Retry
              </button>
            ) : null}
            {answer.state === 'streaming' ? (
              <button
                type="button"
                aria-label={`Cancel answer to ${answer.question}`}
                onClick={() => conversation.cancel(answer.id)}
              >
                Cancel
              </button>
            ) : null}
          </div>
        </div>
      ))}
      <form onSubmit={submit} className="mt-4 flex max-w-[620px] flex-col gap-2">
        <label
          htmlFor={inputId}
          className="text-xs font-semibold tracking-[0.08em] text-[var(--muted)] uppercase"
        >
          Ask a question
        </label>
        <input
          id={inputId}
          data-ask-question
          className={FIELD}
          placeholder="What would you like to know?"
          value={question}
          onChange={(event) => conversation.setDraft(event.target.value)}
          maxLength={32 * 1024}
        />
        <button type="submit" className={`${BUTTON} self-start`}>
          Ask
        </button>
      </form>
    </section>
  )
}
