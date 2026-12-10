import type { CsvWorkerFactory, CsvWorkerLike } from './csv-parse-worker'
import { type CsvWorkerAck, type CsvWorkerData, csvWorkerMessages } from './csv-worker-handler'

/**
 * The Vitest stand-in for the `?nodeWorker` host: it runs the worker handler in the test
 * process and speaks the same message/error/exit protocol, so the client's timeout,
 * crash and typed-error paths stay testable without spawning a thread.
 */
export const createCsvWorker: CsvWorkerFactory = (data: CsvWorkerData) => {
  const listeners = new Map<string, ((value: unknown) => void)[]>()
  const emit = (event: string, value: unknown): void => {
    for (const listener of listeners.get(event) ?? []) listener(value)
  }
  const messages = csvWorkerMessages(data)
  const sendNext = (): void => {
    const next = messages.next()
    if (!next.done) emit('message', next.value)
  }
  // The real worker sends one batch, waits for the client's ack, then sends the next.
  queueMicrotask(sendNext)
  const worker = {
    postMessage: (value: CsvWorkerAck): void => {
      if (value.ack) queueMicrotask(sendNext)
    },
    on: (event: string, listener: (value: unknown) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
      return worker
    },
    removeAllListeners: () => {
      listeners.clear()
      return worker
    },
    terminate: () => Promise.resolve(0),
  }
  return worker as CsvWorkerLike
}
