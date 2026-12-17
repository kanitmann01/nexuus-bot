import { type JSX, useCallback, useRef, useState } from 'react'
import type { IpcError } from '../../shared/ipc-contract'
import type { PluginRunResult } from '../../shared/plugins'
import type { StudioPlugin } from '../../shared/studio'
import { elementText } from './plugin-card-text'
import { BODY, bridgeFailure, ERROR_LINE, MUTED } from './studio-shared'

type RunState = PluginRunResult | { readonly error: IpcError }

type RunPhase =
  | { readonly phase: 'refreshing' | 'running' }
  | { readonly phase: 'idle' }
  | { readonly phase: 'settled'; readonly output: RunState }

export type StudioRow = { readonly plugin: StudioPlugin } & RunPhase

export function useStudioRows() {
  const [rows, setRows] = useState<readonly StudioRow[] | null>(null)
  const [error, setError] = useState<IpcError | null>(null)
  const latestList = useRef(0)

  const reload = useCallback(async (): Promise<StudioPlugin[] | null> => {
    const request = ++latestList.current
    setError(null)
    setRows((current) => current?.map(({ plugin }) => ({ plugin, phase: 'refreshing' })) ?? null)
    try {
      const result = await window.desk.listStudioPlugins()
      if (request !== latestList.current) return null
      if (result.ok) {
        setRows(result.data.plugins.map((plugin) => ({ plugin, phase: 'idle' })))
        return result.data.plugins
      }
      setError(result.error)
    } catch {
      if (request !== latestList.current) return null
      setError(bridgeFailure)
    }
    setRows(null)
    return null
  }, [])

  const replaceOwner = (owner: StudioRow, state: RunPhase): StudioRow => {
    const next = { ...state, plugin: owner.plugin }
    setRows((current) => {
      if (!current) return current
      const index = current.indexOf(owner)
      return index < 0 ? current : current.with(index, next)
    })
    return next
  }

  const run = async (row: Extract<StudioRow, { phase: 'idle' | 'settled' }>) => {
    const attempt = replaceOwner(row, { phase: 'running' })
    let output: RunState
    try {
      const result = await window.desk.runPlugin({ pluginId: row.plugin.id })
      output = result.ok ? result.data : { error: result.error }
    } catch {
      output = { error: bridgeFailure }
    }
    replaceOwner(attempt, { phase: 'settled', output })
  }

  const removeRow = (id: string) =>
    setRows((current) => current?.filter((row) => row.plugin.id !== id) ?? null)

  const dismiss = (row: Extract<StudioRow, { phase: 'settled' }>) =>
    replaceOwner(row, { phase: 'idle' })

  const runAction = (row: StudioRow) =>
    row.phase === 'idle' || row.phase === 'settled' ? () => void run(row) : undefined

  return { rows, error, reload, removeRow, runAction, dismiss }
}

export function StudioRunResult(props: {
  readonly pluginId: string
  readonly authoredVersion?: string | undefined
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
      <p className={MUTED}>
        Ran version {output.version}, the installed copy for this id.
        {props.authoredVersion !== undefined && props.authoredVersion !== output.version
          ? ` It differs from the authored version ${props.authoredVersion}.`
          : ''}
      </p>
      {output.elements.map((element) => (
        <p key={JSON.stringify(element)} data-element-kind={element.kind} className={BODY}>
          {elementText(element)}
        </p>
      ))}
    </div>
  )
}
