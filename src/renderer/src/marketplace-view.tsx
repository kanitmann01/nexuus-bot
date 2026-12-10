import { type JSX, useCallback, useEffect, useId, useState } from 'react'
import type { IpcError } from '../../shared/ipc-contract'
import type {
  MarketplaceEntry,
  PluginCardElement,
  PluginRunResult,
  PluginSummary,
} from '../../shared/plugins'
import { useFaceWait } from './face/useFaceWait'
import { notifyPluginsChanged, subscribePluginsChanged } from './plugin-refresh'

/**
 * The marketplace surface: browse the local catalog, install one release and
 * flip a plugin's enabled state. The desk surface below runs an enabled
 * plugin's action and draws the card it returns.
 */

type ListState<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly error: IpcError }
  | { readonly status: 'success'; readonly data: T }

const bridgeFailure: IpcError = {
  code: 'INTERNAL',
  message: 'The main process did not respond.',
}

const statusText = (entry: MarketplaceEntry): string => {
  if (!entry.installed) return 'Not installed'
  if (!entry.enabled) return 'Installed, disabled'
  if (!entry.eligible) return 'Enabled, not eligible'
  return 'Enabled'
}

const elementText = (element: PluginCardElement): string => {
  const record = element as Record<string, unknown>
  const label = String(record.label ?? '')
  switch (element.kind) {
    case 'text':
      return String(record.text ?? '')
    case 'metric':
    case 'delta':
      return `${label}${label ? ': ' : ''}${String(record.value ?? '')}`
    case 'status':
      return String(record.text ?? '')
    case 'progress':
      return `${label}${label ? ': ' : ''}${String(record.value ?? '')}/${String(record.target ?? '')}`
    default: {
      const rows = Array.isArray(record.rows)
        ? record.rows
        : Array.isArray(record.items)
          ? record.items
          : []
      return rows
        .map((row) =>
          row !== null && typeof row === 'object'
            ? Object.values(row as Record<string, unknown>)
                .filter((value) => typeof value === 'string' && value)
                .join(' · ')
            : String(row),
        )
        .join(' | ')
    }
  }
}

export function MarketplaceView(): JSX.Element {
  const [state, setState] = useState<ListState<MarketplaceEntry[]>>({ status: 'loading' })
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<{ id: string; error: IpcError } | null>(null)
  useFaceWait(useId(), {
    active: busy !== null,
    label: 'Working on a plugin',
    quiet: actionError !== null,
    mood: 'working',
  })

  const load = useCallback(async (): Promise<void> => {
    // An older preload may not expose the marketplace yet; that is an empty
    // catalog, not an error the desk should shout about.
    if (typeof window.desk.listMarketplace !== 'function') {
      setState({ status: 'success', data: [] })
      return
    }
    try {
      const result = await window.desk.listMarketplace()
      setState(
        result.ok
          ? { status: 'success', data: result.data }
          : { status: 'error', error: result.error },
      )
    } catch {
      setState({ status: 'error', error: bridgeFailure })
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const act = async (
    id: string,
    action: () => Promise<Awaited<ReturnType<typeof window.desk.listMarketplace>>>,
  ): Promise<void> => {
    setBusy(id)
    setActionError(null)
    try {
      const result = await action()
      if (result.ok) {
        setState({ status: 'success', data: result.data })
        // The desk's action list is a sibling surface; tell it to reload.
        notifyPluginsChanged()
      } else setActionError({ id, error: result.error })
    } catch {
      setActionError({ id, error: bridgeFailure })
    } finally {
      setBusy(null)
    }
  }

  const entries = state.status === 'success' ? state.data : []
  return (
    <section aria-label="Marketplace" className="max-w-[720px] text-sm leading-relaxed">
      <h2 className="text-base font-semibold">Marketplace</h2>
      <p className="text-[var(--muted)]">
        Plugins are read from the local catalog. Nothing is downloaded.
      </p>
      {state.status === 'loading' ? <p>Reading the marketplace…</p> : null}
      {state.status === 'error' ? (
        <p role="alert" data-error-code={state.error.code} className="text-[var(--bad)]">
          {state.error.message}
        </p>
      ) : null}
      {state.status === 'success' && entries.length === 0 ? (
        <p>No plugins are in the catalog yet.</p>
      ) : null}
      <ul className="flex list-none flex-col gap-4 p-0">
        {entries.map((entry) => (
          <li
            key={entry.id}
            data-plugin-id={entry.id}
            data-plugin-status={statusText(entry)}
            className="rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-5 py-4"
          >
            <div className="flex items-baseline justify-between gap-4">
              <strong>{entry.name}</strong>
              <span className="text-xs text-[var(--muted)]">
                {entry.publisher} · {entry.version} · {entry.category}
              </span>
            </div>
            <p className="my-2 text-[var(--text-2)]">{entry.summary}</p>
            <p className="m-0 text-xs text-[var(--muted)]">{statusText(entry)}</p>
            {entry.reasons
              .filter((reason) => reason.code !== 'plugin:disabled')
              .map((reason) => (
                <p
                  key={reason.code}
                  data-reason-code={reason.code}
                  className="m-0 text-xs text-[var(--bad)]"
                >
                  {reason.message}
                </p>
              ))}
            <div className="mt-3 flex gap-2">
              {entry.installed ? (
                <button
                  type="button"
                  disabled={busy === entry.id}
                  onClick={() =>
                    void act(entry.id, () =>
                      window.desk.setPluginEnabled({ pluginId: entry.id, enabled: !entry.enabled }),
                    )
                  }
                >
                  {entry.enabled ? 'Disable' : 'Enable'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy === entry.id}
                  onClick={() =>
                    void act(entry.id, () =>
                      window.desk.installMarketplacePlugin({ pluginId: entry.id }),
                    )
                  }
                >
                  Install
                </button>
              )}
            </div>
            {actionError?.id === entry.id ? (
              <p
                role="alert"
                data-error-code={actionError.error.code}
                className="mt-2 text-[var(--bad)]"
              >
                {actionError.error.message}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** One enabled plugin's action and the card it produced, on the desk. */
export function PluginDesk(): JSX.Element {
  const [state, setState] = useState<ListState<PluginSummary[]>>({ status: 'loading' })
  const [outputs, setOutputs] = useState<
    Record<string, PluginRunResult | { readonly error: IpcError }>
  >({})
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async (): Promise<void> => {
    if (typeof window.desk.listPlugins !== 'function') {
      setState({ status: 'success', data: [] })
      return
    }
    try {
      const result = await window.desk.listPlugins()
      setState(
        result.ok
          ? { status: 'success', data: result.data }
          : { status: 'error', error: result.error },
      )
    } catch {
      setState({ status: 'error', error: bridgeFailure })
    }
  }, [])

  useEffect(() => {
    void load()
    return subscribePluginsChanged(() => void load())
  }, [load])

  const run = async (pluginId: string): Promise<void> => {
    setBusy(pluginId)
    try {
      const result = await window.desk.runPlugin({ pluginId })
      setOutputs((current) => ({
        ...current,
        [pluginId]: result.ok ? result.data : { error: result.error },
      }))
    } catch {
      setOutputs((current) => ({ ...current, [pluginId]: { error: bridgeFailure } }))
    } finally {
      setBusy(null)
    }
  }

  const runnable =
    state.status === 'success' ? state.data.filter((item) => item.enabled && item.eligible) : []
  return (
    <section aria-label="Plugin actions" className="max-w-[620px] text-sm leading-relaxed">
      <h2 className="text-base font-semibold">Plugin actions</h2>
      {state.status === 'loading' ? <p>Reading plugins…</p> : null}
      {state.status === 'error' ? (
        <p role="alert" data-error-code={state.error.code}>
          {state.error.message}
        </p>
      ) : null}
      {state.status === 'success' && runnable.length === 0 ? (
        <p>No plugin actions are enabled.</p>
      ) : null}
      <ul className="flex list-none flex-col gap-3 p-0">
        {runnable.map((plugin) => {
          const output = outputs[plugin.id]
          return (
            <li key={plugin.id} data-plugin-run={plugin.id}>
              <button
                type="button"
                disabled={busy === plugin.id}
                onClick={() => void run(plugin.id)}
              >
                Run {plugin.name}
              </button>
              {output === undefined ? null : 'error' in output ? (
                <p role="alert" data-error-code={output.error.code} className="text-[var(--bad)]">
                  {output.error.message}
                </p>
              ) : (
                <div
                  data-plugin-output={plugin.id}
                  data-plugin-state={output.state}
                  className="mt-2"
                >
                  {output.elements.map((element) => (
                    <p key={JSON.stringify(element)} data-element-kind={element.kind}>
                      {elementText(element)}
                    </p>
                  ))}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
