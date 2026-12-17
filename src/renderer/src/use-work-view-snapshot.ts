import { useCallback, useEffect, useRef, useState } from 'react'
import type { WorkView } from '../../shared/work-view'
import { subscribeInboxChanged } from './inbox-refresh'
import { subscribeReadinessChanged } from './readiness-refresh'
import type { IpcCallState } from './use-ipc-result'

const loading: IpcCallState<WorkView> = { status: 'loading' }

interface SnapshotState {
  readonly settled: IpcCallState<WorkView>
  readonly foreground: boolean
}

const readWorkView = async (): Promise<IpcCallState<WorkView>> => {
  try {
    const result = await window.desk.getWorkView()
    return result.ok
      ? { status: 'success', data: result.data }
      : { status: 'error', error: result.error }
  } catch {
    return {
      status: 'error',
      error: { code: 'INTERNAL', message: 'The main process did not respond.' },
    }
  }
}

export const useWorkViewSnapshot = () => {
  const owner = useRef<{ latest: number } | null>(null)
  const [state, setState] = useState<SnapshotState>({ settled: loading, foreground: false })

  const request = useCallback((foreground: boolean) => {
    const lifetime = owner.current
    if (lifetime === null) return
    const attempt = ++lifetime.latest
    if (foreground) setState((previous) => ({ ...previous, foreground: true }))
    void readWorkView().then((result) => {
      if (owner.current !== lifetime || lifetime.latest !== attempt) return
      setState({ settled: result, foreground: false })
    })
  }, [])

  useEffect(() => {
    const lifetime = { latest: 0 }
    owner.current = lifetime
    const refresh = () => {
      if (owner.current === lifetime) request(false)
    }
    const stop = [subscribeReadinessChanged(refresh), subscribeInboxChanged(refresh)]
    if (typeof window.desk.onMailChanged === 'function') {
      stop.push(window.desk.onMailChanged(refresh))
    }
    if (typeof window.desk.onSourcesChanged === 'function') {
      stop.push(window.desk.onSourcesChanged(refresh))
    }
    refresh()
    return () => {
      if (owner.current === lifetime) owner.current = null
      for (const unsubscribe of stop) unsubscribe()
    }
  }, [request])

  const retry = useCallback(() => request(true), [request])
  return { settled: state.settled, view: state.foreground ? loading : state.settled, retry }
}
