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

const toolBlock = (body: string): string => `\n\`\`\`nexuus-tool\n${body}\n\`\`\`\n`

export const createStubModel = (): ModelClient => ({
  chat: async () => ({
    ok: false,
    error: { kind: 'not-configured', message: 'The eval stub only streams.' },
  }),
  stream: async function* (question): AsyncGenerator<ModelStreamPart> {
    const text = question.toLowerCase()
    if (text.includes('tool keep-skill result')) {
      yield { type: 'text', text: 'Saved.' }
      yield { type: 'complete' }
      return
    }
    if (text.includes('turn what you know') && text.includes('reusable skill')) {
      if (!text.includes('nx-total')) {
        yield { type: 'text', text: 'I do not know a total format to save.' }
        yield { type: 'complete' }
        return
      }
      yield {
        type: 'text',
        text: `Saving what I know.${toolBlock(
          JSON.stringify({
            tool: 'keep-skill',
            name: 'Receipt totals',
            steps: 'Prefix every receipt total with NX-TOTAL:.',
            reason: 'the same format keeps coming back',
          }),
        )}`,
      }
      yield { type: 'complete' }
      return
    }
    if (text.includes('tool use-skill result')) {
      yield {
        type: 'text',
        text: text.includes('nx-total') ? 'NX-TOTAL: 12.50' : 'I do not know that format.',
      }
      yield { type: 'complete' }
      return
    }
    if (text.includes('tool reflect result')) {
      const id = /skill ([0-9a-f-]{36})/.exec(question)?.[1]
      yield {
        type: 'text',
        text: id
          ? `Reading my skill.${toolBlock(JSON.stringify({ tool: 'use-skill', id }))}`
          : 'I have nothing stored.',
      }
      yield { type: 'complete' }
      return
    }
    if (
      text.includes('what is the receipt total') &&
      text.includes('you have learning tools') &&
      !text.includes('tool ')
    ) {
      yield {
        type: 'text',
        text: `Checking what I learned.${toolBlock('{"tool":"reflect"}')}`,
      }
      yield { type: 'complete' }
      return
    }
    if (text.includes('tool keep-belief result')) {
      yield { type: 'text', text: 'I will ask before marking an item read.' }
      yield { type: 'complete' }
      return
    }
    if (text.includes('tool feedback-list result')) {
      const ids = [...question.matchAll(/([0-9a-f-]{36}) (?:accepted|dismissed)/g)].map(
        (match) => match[1],
      )
      if (ids.length > 0) {
        yield {
          type: 'text',
          text: `I see mixed feedback.${toolBlock(
            JSON.stringify({
              tool: 'keep-belief',
              statement: 'Kanit is unsure; ask before marking an item read.',
              reason: 'his accept and dismiss decisions are mixed',
              evidence: ids,
            }),
          )}`,
        }
        yield { type: 'complete' }
        return
      }
    }
    if (
      text.includes('you have learning tools') &&
      text.includes('what should you believe') &&
      !text.includes('tool feedback-list result')
    ) {
      yield {
        type: 'text',
        text: `Checking my feedback.${toolBlock('{"tool":"feedback-list"}')}`,
      }
      yield { type: 'complete' }
      return
    }
    yield { type: 'text', text: answerFor(question) }
    yield { type: 'complete' }
  },
})
