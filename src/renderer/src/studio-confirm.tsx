import type { JSX } from 'react'
import { BUTTON } from './control-styles'
import { FIELD, INNER, LABEL } from './studio-shared'

/**
 * The typed confirm that guards a discard. It is one control for two openers
 * (the stale banner and the draft's Discard action), so its copy names what
 * each one will and will not drop.
 */
export interface StudioDiscardConfirmProps {
  readonly kind: 'stale' | 'draft'
  readonly text: string
  readonly onChange: (text: string) => void
  readonly onConfirm: () => void
  readonly onCancel: () => void
}

export function StudioDiscardConfirm(props: StudioDiscardConfirmProps): JSX.Element {
  return (
    <section
      id="studio-confirm-discard"
      aria-label="Confirm discard"
      className={INNER}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        props.onCancel()
      }}
    >
      <p className="m-0 text-sm text-[var(--text-2)]">
        {props.kind === 'stale'
          ? 'Reload this plugin from the store? Your plugin field edits will be discarded; the changelog and license grant are kept.'
          : 'Discard the unsaved edits?'}
      </p>
      <label htmlFor="studio-discard-confirm" className={`${LABEL} mt-2 block`}>
        Type "discard" to confirm
      </label>
      <input
        id="studio-discard-confirm"
        value={props.text}
        onChange={(event) => props.onChange(event.target.value)}
        className={`${FIELD} mt-1`}
      />
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          className={BUTTON}
          disabled={props.text !== 'discard'}
          onClick={props.onConfirm}
        >
          {props.kind === 'stale' ? 'Reload plugin' : 'Discard edits'}
        </button>
        <button type="button" className={BUTTON} onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </section>
  )
}
