import { type CsvWorkerAck, type CsvWorkerData, csvWorkerMessages } from './csv-worker-handler'

/** The worker-thread surface the loop needs; a test can drive it without a real thread. */
export interface CsvWorkerPort {
  postMessage(message: unknown): void
  on(event: 'message', listener: (message: unknown) => void): unknown
}

/**
 * Sends one batch at a time, waiting for the client's ack between batches. A burst of
 * messages would all be cloned and drained in one event-loop turn, which is exactly the
 * long main-thread block this worker exists to avoid.
 */
export const runCsvWorker = (port: CsvWorkerPort, data: CsvWorkerData): void => {
  const messages = csvWorkerMessages(data)
  const sendNext = (): void => {
    const next = messages.next()
    if (!next.done) port.postMessage(next.value)
  }
  port.on('message', (message) => {
    if ((message as CsvWorkerAck | null)?.ack === true) sendNext()
  })
  sendNext()
}
