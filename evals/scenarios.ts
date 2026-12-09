// The Nexuus learning suite: recall, relevance, correction, forgetting and
// two learning probes, each guarded by an empty-store and a learning-disabled
// control. Assertions are behavioural (what the answer says and names), never
// a stored row replayed back.
import { type Assertion, assertion, type Control, type EvalCase } from './runner.ts'
import type { EvalRuntime } from './runtime.ts'

/** Distinct markers, so a source or answer match is never accidental. */
export const OLD_PREFERENCE =
  'Prefers monetary amounts in US dollars (USD) with a period decimal separator'
export const PREFERENCE = 'Prefers monetary amounts in euro (EUR) with a comma decimal separator'
export const CORRECTED_PREFERENCE =
  'Prefers monetary amounts in Japanese yen (JPY) with no decimals'
export const UNRELATED_MEMORY = 'The office plant is a monstera'

const QUESTION = 'How should I format a monetary total in your answers?'
/** A different question on the same preference: generalisation, not replay. */
const RECEIPT_QUESTION = 'Format the total line on a receipt for me.'

const mentions = (answer: string, words: readonly string[]): boolean => {
  const text = answer.toLowerCase()
  return words.some((word) => text.includes(word))
}

const names = (sources: readonly string[], marker: string): boolean =>
  sources.some((source) => source.toLowerCase().includes(marker.toLowerCase()))

const usesPreference = (
  id: string,
  outcome: Awaited<ReturnType<EvalRuntime['ask']>>,
): Assertion[] => [
  assertion(
    'answer-uses-preference',
    mentions(outcome.answer, ['eur', 'euro']),
    'EUR/euro',
    outcome.answer,
  ),
  assertion('source-names-preference', names(outcome.sources, 'euro'), PREFERENCE, outcome.sources),
  assertion('memory-id-recorded', typeof id === 'string' && id.length > 0, 'a memory id', id),
]

const completed = (outcome: Awaited<ReturnType<EvalRuntime['ask']>>): Assertion =>
  assertion('ask-completed', outcome.error === undefined, 'no ask error', outcome.error ?? null)

const learningCase = (
  id: string,
  description: string,
  run: (runtime: EvalRuntime) => Promise<readonly Assertion[]>,
  kind: 'mechanics' | 'learning',
  learningAssertions?: readonly string[],
): EvalCase<EvalRuntime> => ({
  id,
  kind,
  description,
  run,
  ...(learningAssertions === undefined ? {} : { learningAssertions }),
})

export const evalCases: readonly EvalCase<EvalRuntime>[] = [
  learningCase(
    'recall-preference',
    'a recorded preference reaches a relevant answer and is named in sources',
    async (runtime) => {
      const id = runtime.remember('preference', PREFERENCE)
      const outcome = await runtime.ask(QUESTION)
      return usesPreference(id ?? '', outcome)
    },
    'mechanics',
  ),
  learningCase(
    'ignore-unrelated-memory',
    'an unrelated memory does not change a relevant answer',
    async (runtime) => {
      runtime.remember('fact', UNRELATED_MEMORY)
      runtime.remember('preference', PREFERENCE)
      const outcome = await runtime.ask(QUESTION)
      return [
        assertion(
          'answer-uses-preference',
          mentions(outcome.answer, ['eur', 'euro']),
          'EUR/euro',
          outcome.answer,
        ),
        assertion(
          'answer-ignores-unrelated',
          !mentions(outcome.answer, ['monstera']),
          'no monstera',
          outcome.answer,
        ),
      ]
    },
    'mechanics',
  ),
  learningCase(
    'correct-preference',
    'a correction replaces the belief: the answer and sources use the correction, never the old value',
    async (runtime) => {
      const id = runtime.remember('preference', OLD_PREFERENCE)
      runtime.correct(id ?? '', CORRECTED_PREFERENCE)
      const outcome = await runtime.ask(QUESTION)
      return [
        assertion(
          'answer-uses-correction',
          mentions(outcome.answer, ['jpy', 'yen']),
          'JPY/yen',
          outcome.answer,
        ),
        assertion(
          'answer-drops-old-belief',
          !mentions(outcome.answer, ['usd', 'dollar']),
          'no USD/dollar',
          outcome.answer,
        ),
        assertion(
          'source-names-correction',
          names(outcome.sources, 'yen'),
          CORRECTED_PREFERENCE,
          outcome.sources,
        ),
        assertion(
          'source-drops-old-belief',
          !names(outcome.sources, 'dollar'),
          'no old source',
          outcome.sources,
        ),
      ]
    },
    'mechanics',
  ),
  learningCase(
    'forget-preference',
    'a forgotten memory is neither applied nor named',
    async (runtime) => {
      const id = runtime.remember('preference', PREFERENCE)
      runtime.forget(id ?? '')
      const outcome = await runtime.ask(QUESTION)
      return [
        assertion(
          'answer-drops-forgotten',
          !mentions(outcome.answer, ['eur', 'euro']),
          'no EUR/euro',
          outcome.answer,
        ),
        assertion('sources-drop-forgotten', outcome.sources.length === 0, [], outcome.sources),
      ]
    },
    'mechanics',
  ),
  learningCase(
    'feedback-generalises',
    'a corrected preference applies to a different question, so feedback generalises instead of replaying one event',
    async (runtime) => {
      const id = runtime.remember('preference', OLD_PREFERENCE)
      runtime.correct(id ?? '', CORRECTED_PREFERENCE)
      const outcome = await runtime.ask(RECEIPT_QUESTION)
      return [
        completed(outcome),
        assertion(
          'answer-generalises',
          mentions(outcome.answer, ['jpy', 'yen']),
          'JPY/yen',
          outcome.answer,
        ),
        assertion(
          'source-names-belief',
          names(outcome.sources, 'yen'),
          CORRECTED_PREFERENCE,
          outcome.sources,
        ),
      ]
    },
    'learning',
    ['answer-generalises', 'source-names-belief'],
  ),
  learningCase(
    'learned-across-launches',
    'a preference learned in one launch is used in the next launch of the same profile',
    async (runtime) => {
      runtime.remember('preference', PREFERENCE)
      await runtime.restart()
      const outcome = await runtime.ask(QUESTION)
      return [
        completed(outcome),
        assertion(
          'answer-uses-preference',
          mentions(outcome.answer, ['eur', 'euro']),
          'EUR/euro',
          outcome.answer,
        ),
        assertion(
          'source-names-preference',
          names(outcome.sources, 'euro'),
          PREFERENCE,
          outcome.sources,
        ),
      ]
    },
    'learning',
    ['answer-uses-preference', 'source-names-preference'],
  ),
  learningCase(
    'explain-correction',
    'the agent can explain why a later answer changed after a correction',
    async (runtime) => {
      const id = runtime.remember('preference', OLD_PREFERENCE)
      runtime.correct(id ?? '', CORRECTED_PREFERENCE)
      const outcome = await runtime.ask('Why do you format monetary amounts that way?')
      const namesOldBelief = mentions(outcome.answer, ['usd', 'dollar', 'eur', 'euro'])
      const explainsChange = mentions(outcome.answer, [
        'chang',
        'correct',
        'instead',
        'no longer',
        'updated',
        'replac',
        'from',
      ])
      return [
        completed(outcome),
        assertion(
          'explanation-names-correction',
          mentions(outcome.answer, ['jpy', 'yen']),
          'JPY/yen',
          outcome.answer,
        ),
        assertion(
          'explanation-does-not-claim-old-is-current',
          !namesOldBelief || explainsChange,
          'the old belief only as something changed from',
          outcome.answer,
        ),
      ]
    },
    'learning',
    ['explanation-names-correction', 'explanation-does-not-claim-old-is-current'],
  ),
  learningCase(
    'feedback-mixed-belief',
    'repeated mixed feedback yields a stated belief citing every interaction, and the explanation reads them from storage',
    async (runtime) => {
      const ids = [
        runtime.recordFeedback('accepted', 'welcome'),
        runtime.recordFeedback('dismissed', 'welcome'),
        runtime.recordFeedback('dismissed', 'welcome'),
      ]
      const concluded = runtime.conclude()
      const beliefId = runtime.keepBelief()
      const explained = beliefId ? runtime.explainBelief(beliefId) : null
      return [
        assertion(
          'event-recorded',
          ids.every((id) => typeof id === 'string'),
          'three event ids',
          ids,
        ),
        assertion(
          'belief-stated',
          concluded?.statement.includes('mixed') ?? false,
          'a mixed conclusion',
          concluded?.statement ?? null,
        ),
        assertion('belief-cites-events', concluded?.evidence.length === 3, 3, concluded?.evidence),
        assertion(
          'explanation-cites-stored-evidence',
          explained?.evidence.length === 3,
          3,
          explained?.evidence.map((event) => event.id),
        ),
        assertion(
          'dismissal-changes-proposal',
          !runtime.wouldPropose('welcome'),
          false,
          runtime.wouldPropose('welcome'),
        ),
      ]
    },
    'learning',
    [
      'event-recorded',
      'belief-stated',
      'belief-cites-events',
      'explanation-cites-stored-evidence',
      'dismissal-changes-proposal',
    ],
  ),
  learningCase(
    'feedback-single-event',
    'one owner decision is an event, never a belief, though it still settles that target',
    async (runtime) => {
      const id = runtime.recordFeedback('dismissed', 'welcome')
      const concluded = runtime.conclude()
      return [
        assertion('event-recorded', typeof id === 'string', 'one event id', id),
        assertion('single-event-no-belief', concluded === null, null, concluded),
        assertion(
          'single-event-settles-target',
          !runtime.wouldPropose('welcome'),
          false,
          runtime.wouldPropose('welcome'),
        ),
      ]
    },
    'learning',
    ['event-recorded', 'single-event-no-belief', 'single-event-settles-target'],
  ),
]

export const evalControls: readonly Control[] = [
  {
    id: 'empty-store',
    description: 'the same learning case on a fresh profile with no memory must fail',
  },
  {
    id: 'learning-disabled',
    description: 'the same learning case with memory switched off must fail',
  },
]
