import type { JSX } from 'react'
import type { IpcErrorCode } from '../../shared/ipc-contract'
import type { SettingsFocusTarget } from './settings-focus'

const TEXT_BUTTON =
  'cursor-pointer rounded-md border border-[var(--rule)] bg-transparent px-2.5 py-1 text-xs text-[var(--text-2)] transition-colors motion-reduce:transition-none hover:border-[var(--rule-strong)] hover:text-[var(--text)]'

export interface AiKeyPromptProps {
  /** The typed error the model call returned. */
  readonly message: string
  readonly code?: IpcErrorCode | undefined
  /** Routes to the Settings view, asking it to focus the AI key field; without it the prompt is only the message. */
  readonly onOpenSettings?: ((focus: SettingsFocusTarget) => void) | undefined
}

/**
 * The in-context answer to a model call made without a key: the typed error
 * and the way to the settings screen, instead of a silent failure or a
 * dead-end retry.
 */
export function AiKeyPrompt({ message, code, onOpenSettings }: AiKeyPromptProps): JSX.Element {
  return (
    <div
      data-ai-key-prompt="true"
      className="flex flex-col items-start gap-2 rounded-[var(--r-field)] border border-[var(--rule)] bg-[var(--surface)] px-3.5 py-2.5"
    >
      <p role="alert" data-error-code={code} className="m-0 text-sm text-[var(--bad)]">
        {message}
      </p>
      {onOpenSettings ? (
        <button type="button" className={TEXT_BUTTON} onClick={() => onOpenSettings('ai-key')}>
          Add AI key
        </button>
      ) : null}
    </div>
  )
}
