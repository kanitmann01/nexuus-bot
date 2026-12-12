// #260 D6: a saved draft is an approval the user gave, so it fires the same
// first-approval funnel event as an executed action; other card states do not.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createConversationStore } from './ask-view'

const recordOnboardingEvent = vi.fn(async () => ({ ok: true as const, data: { recorded: true } }))

beforeEach(() => {
  recordOnboardingEvent.mockClear()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { recordOnboardingEvent },
  })
})

describe('the first approval funnel event', () => {
  it('fires on a saved draft, not only on an executed action', () => {
    // pins: the saved-but-not-opened outcome still counts as the first approval
    const store = createConversationStore()
    store.setCardState('one', 'saved')
    expect(recordOnboardingEvent).toHaveBeenCalledWith({ eventName: 'first_approval' })
    recordOnboardingEvent.mockClear()
    store.setCardState('two', 'executed')
    expect(recordOnboardingEvent).toHaveBeenCalledWith({ eventName: 'first_approval' })
    recordOnboardingEvent.mockClear()
    store.setCardState('three', 'cancelled')
    expect(recordOnboardingEvent).not.toHaveBeenCalled()
  })
})
