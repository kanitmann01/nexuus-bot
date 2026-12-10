import { parentPort, workerData } from 'node:worker_threads'
import { type CsvWorkerAck, type CsvWorkerData, csvWorkerMessages } from './csv-worker-handler'

if (!parentPort) throw new Error('The CSV worker must run in a worker thread.')

const port = parentPort
const messages = csvWorkerMessages(workerData as CsvWorkerData)
/**
 * One batch at a time: a burst of messages would all be cloned and drained in one
 * event-loop turn, which is exactly the long block this worker exists to avoid.
 */
const sendNext = (): void => {
  const next = messages.next()
  if (!next.done) port.postMessage(next.value)
}
port.on('message', (message: CsvWorkerAck) => {
  if (message?.ack === true) sendNext()
})
sendNext()
