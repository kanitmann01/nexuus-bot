import type { JSX } from 'react'
import type { IpcError } from '../../shared/ipc-contract'
import type { PluginRunResult } from '../../shared/plugins'
import { elementText } from './plugin-card-text'
import { BODY, ERROR_LINE, MUTED } from './studio-shared'

/**
 * One plugin run's result: its card elements as plain text in a status region,
 * or its typed failure. Nothing here builds markup from plugin data.
 */

export type RunState = PluginRunResult | { readonly error: IpcError }

export function StudioRunResult(props: {
  readonly pluginId: string
  readonly output: RunState
}): JSX.Element {
  const { output } = props
  if ('error' in output) {
    if (output.error.code === 'PLUGIN_NOT_INSTALLED') {
      return (
        <p role="alert" data-error-code="PLUGIN_NOT_INSTALLED" className={MUTED}>
          This artifact is not installed on the desk. This build cannot install a Studio draft yet.
        </p>
      )
    }
    return (
      <p role="alert" data-error-code={output.error.code} className={ERROR_LINE}>
        {output.error.message}
      </p>
    )
  }
  return (
    <div
      role="status"
      data-plugin-output={props.pluginId}
      data-plugin-state={output.state}
      className="flex min-w-0 flex-col gap-1"
    >
      {output.elements.map((element) => (
        <p key={JSON.stringify(element)} data-element-kind={element.kind} className={BODY}>
          {elementText(element)}
        </p>
      ))}
    </div>
  )
}
