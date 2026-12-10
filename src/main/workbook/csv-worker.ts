import { parentPort, workerData } from 'node:worker_threads'
import type { CsvWorkerData } from './csv-worker-handler'
import { runCsvWorker } from './csv-worker-loop'

if (!parentPort) throw new Error('The CSV worker must run in a worker thread.')

runCsvWorker(parentPort, workerData as CsvWorkerData)
