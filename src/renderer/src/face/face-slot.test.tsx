// Focused tests for FaceSlot (slice B2 of #106), against small local components only.
//
// Contract asserted, taken from the v0.1.2 source and spec 030 (the store is module-level):
//  - FaceSlot needs NO provider and no context. It reads the shared face store, so a bare render in
//    any root works, also under StrictMode, and it never throws for lack of a FaceProvider. (There is
//    no FaceProvider component in the port to wrap with; `FaceProvider.tsx` only exports hooks.)
//  - `slot="rail"` and `slot="modal"` each render one `<span class="face-slot face-slot-<slot>"
//    data-face-slot="<slot>" aria-hidden="true">` hosting one AgentFace.
//  - While any modal slot is mounted the rail slot renders nothing; it returns when the last one is gone.
//  - The face is decoration: `aria-hidden`, nothing focusable inside it, so a dialog's focus order is
//    unchanged by it.
// `matchMedia` is not stubbed: a face created without `reducedMotion` falls back to "no preference"
// when it is missing, which is itself part of what is being run here.
import { act, cleanup, render } from '@testing-library/react'
import { type ReactNode, StrictMode } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { FACE_PRESETS } from './config'
import FaceSlot from './FaceSlot'
import { AGENT_NAME } from './name'
import { getSnapshot, resetFaceStore } from './store'
import { useFaceActivity } from './useFaceActivity'

const FOCUSABLE =
  'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])'

/** A local "desk": the rail slot always, a dialog with its own modal slot and two buttons on demand. */
function Desk({ modalOpen, children }: { modalOpen: boolean; children?: ReactNode }) {
  return (
    <div>
      <nav>
        <FaceSlot slot="rail" />
      </nav>
      {modalOpen ? (
        <div role="dialog" aria-label="Confirm">
          <FaceSlot slot="modal" />
          <button type="button">Cancel</button>
          <button type="button">OK</button>
        </div>
      ) : null}
      {children}
    </div>
  )
}

function GlobalActivity({ mood, label }: { mood: 'blocked' | 'waiting'; label: string }) {
  useFaceActivity({ mood, label })
  return null
}

function ModalActivity() {
  useFaceActivity({ mood: 'listening', scope: 'modal', label: 'In the dialog' })
  return null
}

afterEach(() => {
  cleanup()
  resetFaceStore()
})

describe('FaceSlot: rendering', () => {
  it('renders the rail slot with one face of two eyes at idle', () => {
    const { container } = render(<FaceSlot slot="rail" />)
    const slot = container.querySelector('[data-face-slot="rail"]')
    expect(slot).toBeInTheDocument()
    expect(slot).toHaveClass('face-slot', 'face-slot-rail')
    expect(container.querySelectorAll('.face-box')).toHaveLength(1)
    expect(slot?.querySelectorAll('.face-eye')).toHaveLength(2)
    const face = container.querySelector('.face-box')
    expect(face).toHaveAttribute('data-mood', 'idle')
    expect(face).toHaveAttribute('title', AGENT_NAME)
    expect(face).toHaveClass('face-md')
  })

  it('renders the modal slot as its own region', () => {
    const { container } = render(<FaceSlot slot="modal" />)
    const slot = container.querySelector('[data-face-slot="modal"]')
    expect(slot).toBeInTheDocument()
    expect(slot).toHaveClass('face-slot', 'face-slot-modal')
    expect(container.querySelector('[data-face-slot="rail"]')).toBeNull()
    expect(slot?.querySelectorAll('.face-eye')).toHaveLength(2)
  })

  it('forwards size, className and config to the face', () => {
    const { container } = render(
      <FaceSlot slot="rail" size="sm" className="brand-face" config={FACE_PRESETS.pebble} />,
    )
    const face = container.querySelector('.face-box')
    expect(face).toHaveClass('face-sm', 'brand-face')
    expect(face).toHaveAttribute('data-size', 'sm')
    expect(face).toHaveAttribute('data-preset', 'pebble')
  })

  it('shows the resolved store mood and label on the rail face', () => {
    const { container } = render(
      <Desk modalOpen={false}>
        <GlobalActivity mood="blocked" label="Disk full" />
      </Desk>,
    )
    const face = container.querySelector('[data-face-slot="rail"] .face-box')
    expect(face).toHaveAttribute('data-mood', 'blocked')
    expect(face).toHaveAttribute('title', `${AGENT_NAME}: Disk full`)
  })
})

describe('FaceSlot: no provider', () => {
  it('never needs a FaceProvider: a bare render works, in either slot', () => {
    expect(() => render(<FaceSlot slot="rail" />)).not.toThrow()
    expect(() => render(<FaceSlot slot="modal" />)).not.toThrow()
  })

  it('also works under StrictMode and unmounts cleanly', () => {
    const { container, unmount } = render(
      <StrictMode>
        <FaceSlot slot="rail" />
      </StrictMode>,
    )
    expect(container.querySelectorAll('.face-box')).toHaveLength(1)
    expect(() => unmount()).not.toThrow()
  })
})

describe('FaceSlot: the rail hides while a modal slot exists', () => {
  it('hides the rail face while a modal slot is mounted and brings it back when it goes away', () => {
    const { container, rerender } = render(<Desk modalOpen={false} />)
    expect(container.querySelector('[data-face-slot="rail"]')).toBeInTheDocument()
    expect(getSnapshot().hasModalSlot).toBe(false)

    rerender(<Desk modalOpen />)
    expect(container.querySelector('[data-face-slot="rail"]')).toBeNull()
    expect(container.querySelector('[data-face-slot="modal"]')).toBeInTheDocument()
    // One face on screen at a time.
    expect(container.querySelectorAll('.face-box')).toHaveLength(1)
    expect(getSnapshot().hasModalSlot).toBe(true)

    rerender(<Desk modalOpen={false} />)
    expect(container.querySelector('[data-face-slot="modal"]')).toBeNull()
    expect(container.querySelector('[data-face-slot="rail"]')).toBeInTheDocument()
    expect(container.querySelectorAll('.face-box')).toHaveLength(1)
    expect(getSnapshot().hasModalSlot).toBe(false)
  })

  it('keeps the rail hidden until the LAST modal slot is gone', () => {
    const both = (a: boolean, b: boolean) => (
      <div>
        <FaceSlot slot="rail" />
        {a ? <FaceSlot slot="modal" /> : null}
        {b ? <FaceSlot slot="modal" /> : null}
      </div>
    )
    const { container, rerender } = render(both(true, true))
    expect(container.querySelector('[data-face-slot="rail"]')).toBeNull()

    rerender(both(true, false))
    expect(container.querySelector('[data-face-slot="rail"]')).toBeNull()
    expect(getSnapshot().hasModalSlot).toBe(true)

    rerender(both(false, false))
    expect(container.querySelector('[data-face-slot="rail"]')).toBeInTheDocument()
    expect(getSnapshot().hasModalSlot).toBe(false)
  })

  it('still hides the rail under StrictMode double effects (register, unregister, register)', () => {
    const { container, unmount } = render(
      <StrictMode>
        <Desk modalOpen />
      </StrictMode>,
    )
    expect(getSnapshot().hasModalSlot).toBe(true)
    expect(container.querySelector('[data-face-slot="rail"]')).toBeNull()
    unmount()
    expect(getSnapshot().hasModalSlot).toBe(false)
  })

  it('releases the modal claim when a slot changes from modal to rail', () => {
    const { container, rerender } = render(<FaceSlot slot="modal" />)
    expect(getSnapshot().hasModalSlot).toBe(true)
    rerender(<FaceSlot slot="rail" />)
    expect(getSnapshot().hasModalSlot).toBe(false)
    expect(container.querySelector('[data-face-slot="rail"]')).toBeInTheDocument()
  })

  it('gives the modal face only modal-scoped work and returns the rail to the global mood', () => {
    const { container, rerender } = render(
      <Desk modalOpen>
        <GlobalActivity mood="blocked" label="Rail news" />
        <ModalActivity />
      </Desk>,
    )
    const modalFace = container.querySelector('[data-face-slot="modal"] .face-box')
    expect(modalFace).toHaveAttribute('data-mood', 'listening')
    expect(modalFace).toHaveAttribute('title', `${AGENT_NAME}: In the dialog`)

    rerender(
      <Desk modalOpen={false}>
        <GlobalActivity mood="blocked" label="Rail news" />
      </Desk>,
    )
    expect(container.querySelector('[data-face-slot="rail"] .face-box')).toHaveAttribute(
      'data-mood',
      'blocked',
    )
  })
})

describe('FaceSlot: decoration only', () => {
  it.each(['rail', 'modal'] as const)('marks the %s slot and its face aria-hidden', (slot) => {
    const { container } = render(<FaceSlot slot={slot} />)
    const el = container.querySelector(`[data-face-slot="${slot}"]`)
    expect(el).toHaveAttribute('aria-hidden', 'true')
    expect(el?.querySelector('.face-box')).toHaveAttribute('aria-hidden', 'true')
  })

  it.each(['rail', 'modal'] as const)(
    'holds nothing focusable and no tabindex anywhere in the %s slot',
    (slot) => {
      const { container } = render(<FaceSlot slot={slot} />)
      const el = container.querySelector(`[data-face-slot="${slot}"]`)
      expect(el).toBeInTheDocument()
      expect(el?.querySelectorAll(FOCUSABLE)).toHaveLength(0)
      expect(el?.querySelectorAll('[tabindex]')).toHaveLength(0)
      expect(el?.getAttribute('tabindex')).toBeNull()
    },
  )

  it('leaves the dialog focus order exactly its own two buttons', () => {
    const { getByRole } = render(<Desk modalOpen />)
    const dialog = getByRole('dialog')
    const focusable = Array.from(dialog.querySelectorAll(FOCUSABLE)).map((el) => el.textContent)
    expect(focusable).toEqual(['Cancel', 'OK'])
  })

  it('is out of the accessibility tree: neither slot nor face is exposed by role or name', () => {
    const { container, queryByRole, queryByTitle } = render(<Desk modalOpen={false} />)
    expect(container.querySelector('[data-face-slot="rail"]')).toBeInTheDocument()
    expect(queryByRole('img')).toBeNull()
    expect(queryByRole('button')).toBeNull()
    // `title` is a native tooltip only; it must not make the face discoverable as a labelled node.
    expect(queryByTitle(AGENT_NAME)).toBeInTheDocument()
    expect(queryByTitle(AGENT_NAME)?.closest('[aria-hidden="true"]')).not.toBeNull()
  })

  it('keeps clicks on the face from stealing focus or changing the mood', () => {
    const { container, getByText } = render(<Desk modalOpen />)
    getByText('OK').focus()
    const face = container.querySelector('.face-box') as HTMLElement
    act(() => {
      face.click()
    })
    expect(document.activeElement).toBe(getByText('OK'))
    expect(face).toHaveAttribute('data-mood', 'idle')
  })
})
