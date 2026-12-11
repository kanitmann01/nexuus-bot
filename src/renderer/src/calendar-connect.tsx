import type { JSX } from 'react'
import { BUTTON } from './control-styles'

const PRIMARY =
  'cursor-pointer rounded-[var(--r-field)] border border-transparent bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)] transition-opacity motion-reduce:transition-none hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50'

/** What the controls know about the connection when they render. */
export type CalendarConnectionState = 'connected' | 'disconnected' | 'unreadable'

export interface CalendarConnectControlsProps {
  readonly state: CalendarConnectionState
  readonly busy?: boolean
  readonly onPick: () => void
  readonly onDisconnect: () => void
}

/**
 * The one set of calendar connection actions, shared by the Calendar place and
 * its Settings card. Not connected offers only the picker; connected offers a
 * replace and a disconnect; an unreadable file offers the picker as the way
 * back plus a disconnect, so a file that cannot be read is never a dead end.
 */
export function CalendarConnectControls({
  state,
  busy = false,
  onPick,
  onDisconnect,
}: CalendarConnectControlsProps): JSX.Element {
  return (
    <div className="flex flex-wrap gap-2">
      <button
        type="button"
        className={state === 'connected' ? BUTTON : PRIMARY}
        disabled={busy}
        onClick={onPick}
      >
        {state === 'connected' ? 'Replace file' : 'Choose calendar file'}
      </button>
      {state === 'disconnected' ? null : (
        <button type="button" className={BUTTON} disabled={busy} onClick={onDisconnect}>
          Disconnect
        </button>
      )}
    </div>
  )
}
