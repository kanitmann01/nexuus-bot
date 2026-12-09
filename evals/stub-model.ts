// A deterministic offline stand-in for the model endpoint. It answers from the
// memory text that reached the prompt, so it proves the runner's plumbing and
// controls; it never proves learning, and the report says so.
import type { ModelClient } from '../src/main/model/model-client'
import type { ModelStreamPart } from '../src/main/model/model-stream'

const answerFor = (prompt: string): string => {
  const text = prompt.toLowerCase()
  if (text.includes('why') && (text.includes('yen') || text.includes('jpy')))
    return 'Because your corrected preference is JPY with no decimals.'
  if (text.includes('yen') || text.includes('jpy')) return 'Use JPY with no decimals.'
  if (text.includes('euro') || text.includes('eur'))
    return 'Use EUR with a comma decimal separator.'
  if (text.includes('dollar') || text.includes('usd')) return 'Use USD with a period.'
  return 'I have no recorded preference to apply.'
}

export const createStubModel = (): ModelClient => ({
  chat: async () => ({
    ok: false,
    error: { kind: 'not-configured', message: 'The eval stub only streams.' },
  }),
  stream: async function* (question): AsyncGenerator<ModelStreamPart> {
    yield { type: 'text', text: answerFor(question) }
    yield { type: 'complete' }
  },
})
