import { useEffect, useId, useState } from 'react'
import type { IpcError, IpcResult } from '../../shared/ipc-contract'
import { useFaceWait } from './face/useFaceWait'

/**
 * The renderer-side view of an IPC call. The error branch carries the typed
 * envelope error, so the code and message from the main process reach the UI
 * unchanged.
 */
export type IpcCallState<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'success'; readonly data: T }
  | { readonly status: 'error'; readonly error: IpcError }

const bridgeFailure: IpcError = {
  code: 'INTERNAL',
  message: 'The main process did not respond.',
}

/**
 * Unwraps an IPC envelope into render state. `call` must be stable (wrap it in
 * `useCallback`) because the request runs once per identity change.
 */
export const useIpcResult = <T>(
  call: () => Promise<IpcResult<T>>,
  options?: { label?: string },
): IpcCallState<T> => {
  const [state, setState] = useState<IpcCallState<T>>({ status: 'loading' })
  useFaceWait(useId(), {
    active: state.status === 'loading',
    label: options?.label ?? 'Working',
    quiet: state.status === 'error',
    mood: 'working',
  })

  useEffect(() => {
    let active = true
    // A new call identity is a new request: never show the previous call's
    // data or error while this one is in flight.
    setState((current) => (current.status === 'loading' ? current : { status: 'loading' }))

    const run = async (): Promise<void> => {
      try {
        const result = await call()
        if (!active) {
          return
        }
        setState(
          result.ok
            ? { status: 'success', data: result.data }
            : { status: 'error', error: result.error },
        )
      } catch {
        if (active) {
          setState({ status: 'error', error: bridgeFailure })
        }
      }
    }

    void run()
    return () => {
      active = false
    }
  }, [call])

  return state
}
