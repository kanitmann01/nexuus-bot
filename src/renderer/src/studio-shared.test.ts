// The shared Studio helpers' pure counting: each test names the regression it pins.
import { describe, expect, it } from 'vitest'
import { adjustBusy, type BusyCounts, hasInFlightBusy } from './studio-shared'

describe('adjustBusy', () => {
  // Pins: a count that never returns to zero, or a settle clearing another write.
  it('counts up, removes the key at zero, and leaves the input map untouched', () => {
    const empty: BusyCounts = new Map()
    const once = adjustBusy(empty, 'my-plugin', 1)
    const twice = adjustBusy(once, 'my-plugin', 1)
    const backToOne = adjustBusy(twice, 'my-plugin', -1)
    const settled = adjustBusy(backToOne, 'my-plugin', -1)

    expect(twice.get('my-plugin')).toBe(2)
    expect(backToOne.get('my-plugin')).toBe(1)
    expect(settled.has('my-plugin')).toBe(false)
    expect(settled.size).toBe(0)
    expect(empty.size).toBe(0)
    expect(once.get('my-plugin')).toBe(1)
  })

  // Pins: settling one row's write unlocking the rail while another still runs.
  it('keeps keys independent', () => {
    let counts: BusyCounts = new Map()
    counts = adjustBusy(counts, 'first', 1)
    counts = adjustBusy(counts, 'second', 1)
    counts = adjustBusy(counts, 'first', -1)

    expect(counts.has('first')).toBe(false)
    expect(counts.get('second')).toBe(1)
    expect(hasInFlightBusy(counts)).toBe(true)

    counts = adjustBusy(counts, 'second', -1)
    expect(hasInFlightBusy(counts)).toBe(false)
  })

  // Pins: a plain-object count wedging on prototype keys (the P2-3 regression):
  // "constructor" resolves Object.prototype.constructor instead of a number,
  // so a Record count goes NaN and the key is never removed.
  it.each(['constructor', '__proto__'])('counts and clears the key %s like any other', (key) => {
    let counts: BusyCounts = new Map()
    counts = adjustBusy(counts, key, 1)
    expect(counts.get(key)).toBe(1)
    counts = adjustBusy(counts, key, 1)
    expect(counts.get(key)).toBe(2)
    counts = adjustBusy(counts, key, -1)
    expect(counts.get(key)).toBe(1)
    counts = adjustBusy(counts, key, -1)

    expect(counts.has(key)).toBe(false)
    expect(counts.size).toBe(0)
    expect(hasInFlightBusy(counts)).toBe(false)
  })

  // Pins: an empty or over-settled count reporting a write in flight.
  it('reports no write in flight for an empty map or a decrement past zero', () => {
    expect(hasInFlightBusy(new Map())).toBe(false)
    const settled = adjustBusy(new Map(), 'my-plugin', -1)
    expect(settled.has('my-plugin')).toBe(false)
    expect(hasInFlightBusy(settled)).toBe(false)
  })
})
