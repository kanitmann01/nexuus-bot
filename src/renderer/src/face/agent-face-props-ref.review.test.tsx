// Independent review (slice B2 of #106): AgentFace's props ref is behaviour-equivalent to the source's
// stale-closure read. The brain lifecycle effect has deps [clock]; the brain it builds when the clock
// changes must be built from the props of THAT render (ref written on every render, read inside the effect).
// Scenario: render A (initial props) -> render B (new props, same clock; only the prop effects run) ->
// render C (new clock, props unchanged from B; ONLY the lifecycle effect re-runs, so the new brain's
// construction options are the only thing that can carry B's props across).
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import AgentFace from './AgentFace'
import { createFaceBrain, type FaceBrain, type FaceClock } from './brain'
import { ACTIVE_FACE_CONFIG, FACE_PRESETS } from './config'

function makeClock(): { clock: FaceClock; frames: () => number; timers: () => number } {
  let id = 1
  const frames = new Map<number, unknown>()
  const timers = new Map<number, unknown>()
  return {
    clock: {
      now: () => 0,
      requestFrame: (cb) => {
        const n = id++
        frames.set(n, cb)
        return n
      },
      cancelFrame: (n) => {
        frames.delete(n)
      },
      setTimer: (cb, _ms) => {
        const n = id++
        timers.set(n, cb)
        return n
      },
      clearTimer: (n) => {
        timers.delete(n)
      },
      random: () => 0.5,
    },
    frames: () => frames.size,
    timers: () => timers.size,
  }
}

afterEach(() => cleanup())

describe('AgentFace props ref (review)', () => {
  it('a clock swap builds the new brain from the latest render props, not the mount props', () => {
    const a = makeClock()
    const b = makeClock()
    const brains: Array<FaceBrain | null> = []
    const onBrainReady = (br: FaceBrain | null) => {
      brains.push(br)
    }
    const other = FACE_PRESETS.pebble

    const { rerender, container } = render(
      <AgentFace
        clock={a.clock}
        mood="idle"
        size="md"
        reducedMotion={false}
        onBrainReady={onBrainReady}
      />,
    )
    const first = brains.at(-1)
    expect(first?.getState()).toMatchObject({ mood: 'idle', reducedMotion: false })

    // Render B: new props, same clock.
    rerender(
      <AgentFace
        clock={a.clock}
        mood="working"
        size="sm"
        stepIndex={3}
        reducedMotion
        config={other}
        label="Busy"
        className="late"
        onBrainReady={onBrainReady}
      />,
    )
    expect(first?.getState()).toMatchObject({ mood: 'working', reducedMotion: true })
    // Prop-driven rerender did NOT recreate the brain (effect deps [clock] unchanged).
    expect(brains.filter((x) => x !== null)).toHaveLength(1)

    // Render C: new clock, identical props. Only the lifecycle effect runs.
    rerender(
      <AgentFace
        clock={b.clock}
        mood="working"
        size="sm"
        stepIndex={3}
        reducedMotion
        config={other}
        label="Busy"
        className="late"
        onBrainReady={onBrainReady}
      />,
    )
    const live = brains.filter((x): x is FaceBrain => x !== null)
    expect(live).toHaveLength(2)
    const second = live[1]
    // Old brain torn down exactly once, in order: null then the new brain.
    expect(brains.map((x) => (x === null ? 'null' : 'brain'))).toEqual(['brain', 'null', 'brain'])
    expect(second?.getState()).toMatchObject({
      mood: 'working',
      stepIndex: 3,
      reducedMotion: true,
      running: false,
    })
    // Reduced motion is honoured by the NEW brain: nothing scheduled on the new clock.
    expect(b.frames()).toBe(0)
    expect(b.timers()).toBe(0)
    // Old brain's clock was cleaned up, too.
    expect(a.frames()).toBe(0)
    expect(a.timers()).toBe(0)
    // DOM carries the latest props.
    const box = container.querySelector('.face-box') as HTMLElement
    expect(box.getAttribute('data-mood')).toBe('working')
    expect(box.getAttribute('data-size')).toBe('sm')
    expect(box.getAttribute('data-preset')).toBe(other.id)
    expect(box.className).toContain('late')
    expect(box.getAttribute('title')).toContain('Busy')
  })

  it('discriminates the right implementation from a once-initialised (stale) ref', () => {
    // Model of the WRONG version: construction options frozen at the first render. Driven through the
    // real createFaceBrain to show that the observable state differs from what AgentFace produces above.
    const stale = makeClock()
    const el = () => {
      const box = document.createElement('span')
      const l = document.createElement('span')
      const r = document.createElement('span')
      box.append(l, r)
      return { box, leftEye: l, rightEye: r }
    }
    const wrong = createFaceBrain(el(), {
      clock: stale.clock,
      size: 'md',
      mood: 'idle',
      reducedMotion: false,
      config: ACTIVE_FACE_CONFIG,
    })
    wrong.start()
    expect(wrong.getState()).toMatchObject({ mood: 'idle', reducedMotion: false })
    // ...which is not the state the real component's new brain reports in the test above.
    expect(wrong.getState().mood).not.toBe('working')
    expect(wrong.getState().reducedMotion).not.toBe(true)
    expect(stale.timers() + stale.frames()).toBeGreaterThan(0) // wrong version would be animating
    wrong.destroy()
  })

  it('does not recreate the brain when only the callback identity changes, and reads the newest callback', () => {
    const clock = makeClock().clock
    const seen: string[] = []
    const { rerender, unmount } = render(
      <AgentFace clock={clock} onBrainReady={(br) => seen.push(`one:${br ? 'b' : 'null'}`)} />,
    )
    rerender(
      <AgentFace clock={clock} onBrainReady={(br) => seen.push(`two:${br ? 'b' : 'null'}`)} />,
    )
    expect(seen).toEqual(['one:b'])
    unmount()
    // Cleanup reads the callback ref inside the effect: the newest callback gets the null.
    expect(seen).toEqual(['one:b', 'two:null'])
  })

  it('a clock swap together with prop changes in one render converges on the new props', () => {
    const a = makeClock()
    const b = makeClock()
    const brains: Array<FaceBrain | null> = []
    const onBrainReady = (br: FaceBrain | null) => {
      brains.push(br)
    }
    const { rerender } = render(
      <AgentFace clock={a.clock} mood="idle" onBrainReady={onBrainReady} />,
    )
    rerender(
      <AgentFace
        clock={b.clock}
        mood="thinking"
        size="sm"
        reducedMotion
        onBrainReady={onBrainReady}
      />,
    )
    const second = brains.filter((x): x is FaceBrain => x !== null)[1]
    expect(second?.getState()).toMatchObject({ mood: 'thinking', reducedMotion: true })
    expect(b.frames() + b.timers()).toBe(0)
    expect(a.frames() + a.timers()).toBe(0)
  })
})
