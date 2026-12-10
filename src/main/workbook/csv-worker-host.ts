import type { CsvWorkerFactory, CsvWorkerLike } from './csv-parse-worker'
import spawnCsvWorker from './csv-worker?nodeWorker'

/**
 * electron-vite's `?nodeWorker` import emits the worker as its own chunk and returns a
 * factory around `new Worker(new URL(chunk, import.meta.url))`, so the packaged build
 * ships the module next to the main bundle.
 */
export const createCsvWorker: CsvWorkerFactory = (data) =>
  spawnCsvWorker({ workerData: data }) as CsvWorkerLike
