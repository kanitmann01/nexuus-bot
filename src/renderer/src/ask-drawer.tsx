import { type JSX, useEffect, useRef } from 'react'
import { AskView, type ConversationStore } from './ask-view'
import { BUTTON } from './control-styles'
import FaceSlot from './face/FaceSlot'
import { AGENT_NAME } from './face/name'
import type { SettingsFocusTarget } from './settings-focus'

/**
 * The shortcut's Ask surface: the same conversation store as the Desk Ask,
 * shown as a modal drawer so no second chat state exists. It owns the modal
 * face slot (the rail face hides while it is mounted) and puts focus in the
 * question input, selecting any draft text, every time `focusSignal` moves.
 */
export function AskDrawer({
  store,
  focusSignal,
  onClose,
  onOpenSettings,
}: {
  store: ConversationStore
  focusSignal: number
  onClose: () => void
  onOpenSettings: (focus: SettingsFocusTarget) => void
}): JSX.Element {
  const drawer = useRef<HTMLElement | null>(null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusSignal is the trigger to re-focus and re-select on every shortcut press.
  useEffect(() => {
    const input = drawer.current?.querySelector<HTMLInputElement>('[data-ask-question]')
    input?.focus()
    input?.select()
  }, [focusSignal])

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the backdrop is a pointer-only close affordance; Escape and the Close button are the keyboard path.
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[var(--scrim)]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        ref={drawer}
        role="dialog"
        aria-modal="true"
        aria-label="Ask conversation"
        className="flex h-full w-full max-w-[560px] flex-col overflow-hidden border-l border-[var(--rule)] bg-[var(--surface)]"
      >
        <header className="flex flex-none items-center justify-between gap-4 border-b border-[var(--rule)] px-8 py-5">
          <div className="flex items-center gap-2.5">
            <FaceSlot slot="modal" />
            <h2 className="m-0 text-base font-semibold">Ask {AGENT_NAME}</h2>
          </div>
          <button type="button" className={`${BUTTON} px-2.5 py-1.5 text-xs`} onClick={onClose}>
            Close
          </button>
        </header>
        <div data-ask-scroll className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
          <AskView store={store} onOpenSettings={onOpenSettings} faceScope="modal" />
        </div>
      </section>
    </div>
  )
}
