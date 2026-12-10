import { describe, expect, it, vi } from 'vitest'
import { notifyPluginsChanged, subscribePluginsChanged } from './plugin-refresh'

describe('plugin refresh signal', () => {
  it('notifies every subscriber and stops after unsubscribe', () => {
    const first = vi.fn()
    const second = vi.fn()
    const stopFirst = subscribePluginsChanged(first)
    const stopSecond = subscribePluginsChanged(second)

    notifyPluginsChanged()
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)

    stopFirst()
    notifyPluginsChanged()
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)

    stopSecond()
    notifyPluginsChanged()
    expect(second).toHaveBeenCalledTimes(2)
  })
})
