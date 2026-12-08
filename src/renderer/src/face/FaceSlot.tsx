import { useEffect, useId } from 'react'
import AgentFace from './AgentFace'
import type { FaceConfig } from './config'
import { useFaceActions, useFaceState } from './FaceProvider'

/** Props for FaceSlot. */
export interface FaceSlotProps {
  /** Which shell region hosts this slot. */
  slot: 'rail' | 'modal'
  /** Size variant ('md' default 32px, 'sm' 24px). */
  size?: 'md' | 'sm'
  /** Optional config override forwarded to AgentFace. */
  config?: FaceConfig
  /** Optional className forwarded to AgentFace. */
  className?: string | undefined
}

/**
 * Mount point for the agent face in either the navigation rail or a modal header.
 *
 * When a modal slot is mounted, the rail slot hides automatically so only one
 * face is visible and only the modal's activity drives it. The face state
 * comes from the shared store (spec 030), so a slot works in any root,
 * provider or not.
 */
export default function FaceSlot({ slot, size = 'md', config, className }: FaceSlotProps) {
  const slotId = useId()
  const state = useFaceState()
  const actions = useFaceActions()

  useEffect(() => {
    if (slot !== 'modal') return undefined
    actions.registerModalSlot(slotId)
    return () => actions.unregisterModalSlot(slotId)
  }, [slot, slotId, actions])

  if (slot === 'rail' && state.hasModalSlot) {
    return null
  }

  return (
    // Decorative in both places: out of the accessibility tree and out of
    // the focus order, so a dialog's focus trap and Tab order do not change.
    <span className={`face-slot face-slot-${slot}`} data-face-slot={slot} aria-hidden="true">
      <AgentFace
        size={size}
        mood={state.mood}
        label={state.label}
        stepIndex={state.stepIndex}
        lookTarget={state.lookTarget ?? null}
        subscribePointer={actions.subscribePointer}
        config={config ?? state.config}
        className={className}
      />
    </span>
  )
}
