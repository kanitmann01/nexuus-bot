// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { type CsvWorkerLike, parseCsvOffThread } from './csv-parse-worker'
import { parseWorkbookCsv } from './csv-workbook'
import type { CsvWorkerMessage } from './csv-worker-handler'
import { runCsvWorker } from './csv-worker-loop'
import { WorkbookParseError } from './workbook-row'

const HEADER = 'id,text,amount_cents,updated_at'
const TS = '2026-03-01T09:00:00Z'

/** A worker whose events a test can drive, for the crash and timeout paths. */
const fakeWorker = () => {
  const listeners = new Map<string, ((value: unknown) => void)[]>()
  const listenersFor = (event: string): ((value: unknown) => void)[] => listeners.get(event) ?? []
  const worker = {
    postMessage: vi.fn(),
    on: (event: string, listener: (value: unknown) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
      return worker
    },
    removeAllListeners: vi.fn(() => {
      listeners.clear()
      return worker
    }),
    terminate: vi.fn(() => Promise.resolve(0)),
    emit: (event: string, value?: unknown): void => {
      const listeners = listenersFor(event)
      // Node treats an 'error' event with no listener as an uncaught exception.
      if (event === 'error' && listeners.length === 0) throw value
      for (const listener of listeners) listener(value)
    },
  }
  return worker
}

const nextMicrotask = (): Promise<void> => Promise.resolve()

const codeOf = async (run: Promise<unknown>): Promise<string | undefined> => {
  try {
    await run
  } catch (error) {
    expect(error).toBeInstanceOf(WorkbookParseError)
    return (error as WorkbookParseError).code
  }
  return undefined
}

describe('parseCsvOffThread: the rows match the in-process parser', () => {
  it('parses quoted fields and returns the same rows as parseWorkbookCsv', async () => {
    const csv = `${HEADER}\nb,"two, 2",-5,${TS}\na,First,100,${TS}\n`

    expect(await parseCsvOffThread(csv)).toEqual(parseWorkbookCsv(csv))
  })

  it.each(['sample', 'sample-baseline'])('keeps fixture %s unchanged', async (fixture) => {
    const csv = readFileSync(
      join(import.meta.dirname, '__fixtures__', fixture, 'workbook.csv'),
      'utf8',
    )

    expect(await parseCsvOffThread(csv)).toEqual(parseWorkbookCsv(csv))
  })
})

describe('parseCsvOffThread: typed failures cross the worker boundary', () => {
  it.each([
    ['bad_header', 'id,text\n'],
    ['malformed_csv', `${HEADER}\na,"unterminated\n`],
    ['duplicate_id', `${HEADER}\na,x,1,${TS}\na,y,2,${TS}\n`],
    ['empty_id', `${HEADER}\n,x,1,${TS}\n`],
    ['bad_amount', `${HEADER}\na,x,1.5,${TS}\n`],
    ['bad_timestamp', `${HEADER}\na,x,1,not-a-time\n`],
  ])('keeps the parser code %s', async (code, csv) => {
    expect(await codeOf(parseCsvOffThread(csv))).toBe(code)
  })

  it('keeps the size ceiling as file_too_large, checked again inside the worker', async () => {
    const csv = `${HEADER}\na,x,1,${TS}\n`
    const bytes = Buffer.byteLength(csv)

    expect(await codeOf(parseCsvOffThread(csv, { maxBytes: bytes - 1 }))).toBe('file_too_large')
    expect(await parseCsvOffThread(csv, { maxBytes: bytes })).toHaveLength(1)
    // The ceiling uses the file's real byte length, not the decoded string's (invalid UTF-8 inflates).
    const unicodeCsv = `${HEADER}\na,é,1,${TS}\n`
    expect(
      await parseCsvOffThread(unicodeCsv, {
        maxBytes: Buffer.byteLength(unicodeCsv) - 1,
        byteLength: Buffer.byteLength(unicodeCsv) - 1,
      }),
    ).toHaveLength(1)
  })
})

describe('parseCsvOffThread: a broken worker is a typed error, never a hang', () => {
  it('maps a worker error event to worker_failed', async () => {
    const worker = fakeWorker()
    const run = parseCsvOffThread(`${HEADER}\n`, {
      createWorker: () => worker as unknown as CsvWorkerLike,
    })
    worker.emit('error', new Error('boom'))

    expect(await codeOf(run)).toBe('worker_failed')
    expect(worker.terminate).toHaveBeenCalled()
  })

  it('maps an exit without a message to worker_failed', async () => {
    const worker = fakeWorker()
    const run = parseCsvOffThread(`${HEADER}\n`, {
      createWorker: () => worker as unknown as CsvWorkerLike,
    })
    worker.emit('exit', 0)

    expect(await codeOf(run)).toBe('worker_failed')
  })

  it('maps a malformed response to worker_failed', async () => {
    const worker = fakeWorker()
    const run = parseCsvOffThread(`${HEADER}\n`, {
      createWorker: () => worker as unknown as CsvWorkerLike,
    })
    worker.emit('message', { ok: false, code: 'not-a-real-code' })

    expect(await codeOf(run)).toBe('worker_failed')
  })

  it('maps a factory that throws to worker_failed', async () => {
    const run = parseCsvOffThread(`${HEADER}\n`, {
      createWorker: () => {
        throw new Error('cannot spawn')
      },
    })

    expect(await codeOf(run)).toBe('worker_failed')
  })

  it('times out a worker that never answers', async () => {
    const worker = fakeWorker()

    expect(
      await codeOf(
        parseCsvOffThread(`${HEADER}\n`, {
          createWorker: () => worker as unknown as CsvWorkerLike,
          timeoutMs: 5,
        }),
      ),
    ).toBe('worker_timeout')
    expect(worker.terminate).toHaveBeenCalled()
  })

  it('ignores events that arrive after it has settled', async () => {
    const worker = fakeWorker()
    const run = parseCsvOffThread(`${HEADER}\n`, {
      createWorker: () => worker as unknown as CsvWorkerLike,
    })
    worker.emit('message', { ok: true, rows: [] })
    worker.emit('message', { ok: true, done: true })
    await nextMicrotask()
    // The client keeps a no-op error listener until the terminated thread exits.
    expect(() => worker.emit('error', new Error('late'))).not.toThrow()

    await expect(run).resolves.toEqual([])
  })

  it('joins batched rows and only resolves on the final done message', async () => {
    const worker = fakeWorker()
    const run = parseCsvOffThread(`${HEADER}\n`, {
      createWorker: () => worker as unknown as CsvWorkerLike,
    })
    const first = { id: 'a', text: 'one', amountCents: '1', updatedAt: TS }
    const second = { id: 'b', text: 'two', amountCents: '2', updatedAt: TS }
    worker.emit('message', { ok: true, rows: [first] })
    worker.emit('message', { ok: true, rows: [second] })

    let settled = false
    void run.finally(() => {
      settled = true
    })
    await nextMicrotask()
    expect(settled).toBe(false)

    worker.emit('message', { ok: true, done: true })
    await expect(run).resolves.toEqual([first, second])
  })

  it('the real worker loop sends one batch and waits for an ack', () => {
    const sent: CsvWorkerMessage[] = []
    let onMessage: ((message: unknown) => void) | undefined
    const port = {
      postMessage: (message: unknown) => sent.push(message as CsvWorkerMessage),
      on: (_event: 'message', listener: (message: unknown) => void) => {
        onMessage = listener
      },
    }
    const rows = Array.from({ length: 1001 }, (_, i) => `r${i},text,1,${TS}`).join('\n')
    runCsvWorker(port, {
      text: `${HEADER}\n${rows}\n`,
      byteLength: Buffer.byteLength(`${HEADER}\n${rows}\n`),
      maxBytes: 20 * 1024 * 1024,
    })

    expect(sent).toHaveLength(1) // one batch in flight, not the whole list
    onMessage?.({ ack: true })
    expect(sent).toHaveLength(2)
    onMessage?.({ ack: true })
    expect(sent).toHaveLength(3)
    expect(sent[2]).toEqual({ ok: true, done: true })
    onMessage?.({ ack: true })
    expect(sent).toHaveLength(3) // nothing follows done
  })
})
