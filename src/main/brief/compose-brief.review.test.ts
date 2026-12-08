// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { briefSchema } from '../../shared/brief'
import type { InboxItem } from '../../shared/ipc-contract'
import type { WorkbookDeltaResult, WorkbookRow } from '../../shared/workbook'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { handleBriefRequest } from '../ipc'
import { readWorkbookDelta } from '../workbook/workbook-delta-service'
import { type ComposeBriefInput, captureWorkbook, composeBrief } from './compose-brief'

// Independent verifier review of #36 (binding answers 2, 3, 5, 9 and the IPC envelope).
const NOW = 1_772_611_200_000
const row = (id: string, amountCents: string, text = `row ${id}`): WorkbookRow => ({
  id,
  text,
  amountCents,
  updatedAt: '2026-03-03T07:00:00Z',
})
const ok = (
  delta: Partial<WorkbookDeltaResult['delta']>,
  over: Partial<WorkbookDeltaResult> = {},
): ComposeBriefInput['workbook'] => ({
  ok: true,
  result: {
    status: 'ok',
    baselineCapturedAt: NOW - 1000,
    windowCovered: false,
    delta: { added: [], removed: [], changed: [], ...delta },
    ...over,
  },
})

describe('review: binding answer 5 - ok with a null baseline is an invariant violation', () => {
  it('composeBrief throws rather than coercing', async () => {
    expect(() =>
      composeBrief({
        workbook: ok({}, { baselineCapturedAt: null }),
        inbox: [],
        dataSourcePath: 'd',
        now: NOW,
      }),
    ).toThrow()
  })

  it('the IPC handler turns that throw into INTERNAL (via the guard, no raw text)', async () => {
    const { guardIpcHandlerAsync } = await import('../ipc')
    const result = await guardIpcHandlerAsync(
      async () =>
        await handleBriefRequest({
          senderUrl: 'file:///x',
          payload: {},
          navigationTargets: { appFileUrl: 'file:///x', devServerUrl: undefined } as never,
          readBrief: async () =>
            composeBrief({
              workbook: ok({}, { baselineCapturedAt: null }),
              inbox: [],
              dataSourcePath: 'd',
              now: NOW,
            }),
        }),
    )
    expect(result).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })
  })
})

describe('review: binding answer 2 and 3 - changed highlights', () => {
  it('uses the AFTER row text/amount, delta = after - before, zero-delta ranks last among changed', async () => {
    const brief = composeBrief({
      workbook: ok({
        changed: [
          { before: row('z', '100', 'old z'), after: row('z', '100', 'new z') },
          { before: row('a', '100', 'old a'), after: row('a', '100', 'new a') },
          { before: row('m', '10', 'old m'), after: row('m', '11', 'new m') },
        ],
      }),
      inbox: [],
      dataSourcePath: 'd',
      now: NOW,
    })
    if (brief.workbook.status !== 'ok') throw new Error('expected ok')
    expect(brief.workbook.highlights).toEqual([
      { kind: 'changed', id: 'm', text: 'new m', amountCents: '11', deltaCents: '1' },
      { kind: 'changed', id: 'a', text: 'new a', amountCents: '100', deltaCents: '0' },
      { kind: 'changed', id: 'z', text: 'new z', amountCents: '100', deltaCents: '0' },
    ])
  })

  it('a zero-delta changed row still precedes added rows (spec rank order changed, added, removed)', async () => {
    const brief = composeBrief({
      workbook: ok({
        added: [row('big', '99999999')],
        changed: [{ before: row('c', '5', 'o'), after: row('c', '5', 'n') }],
      }),
      inbox: [],
      dataSourcePath: 'd',
      now: NOW,
    })
    if (brief.workbook.status !== 'ok') throw new Error('expected ok')
    expect(brief.workbook.highlights.map((h) => h.kind)).toEqual(['changed', 'added'])
  })
})

describe('review: binding answer 9 - inbox items carry exactly four fields', () => {
  it('drops body/read and keeps unread-only, newest first', async () => {
    const item = (id: string, at: number, read: boolean): InboxItem => ({
      id,
      title: `t${id}`,
      body: 'SECRET BODY',
      source: 's',
      receivedAt: at,
      read,
    })
    const brief = composeBrief({
      workbook: { ok: false, code: 'file_missing' },
      inbox: [
        item('a', 1, false),
        item('b', 5, true),
        item('c', 3, false),
        item('d', 2, false),
        item('e', 4, false),
      ],
      dataSourcePath: 'd',
      now: NOW,
    })
    expect(brief.inbox.unreadCount).toBe(4)
    expect(brief.inbox.items.map((i) => i.id)).toEqual(['e', 'c', 'd'])
    for (const i of brief.inbox.items)
      expect(Object.keys(i).sort()).toEqual(['id', 'receivedAt', 'source', 'title'])
    expect(JSON.stringify(brief)).not.toContain('SECRET BODY')
    expect(briefSchema.safeParse(brief).success).toBe(true)
  })

  it('does not mutate the input inbox array', async () => {
    const inbox: InboxItem[] = [1, 2, 3].map((n) => ({
      id: `i${n}`,
      title: 't',
      body: 'b',
      source: 's',
      receivedAt: n,
      read: false,
    }))
    const before = inbox.map((i) => i.id)
    composeBrief({
      workbook: { ok: false, code: 'file_missing' },
      inbox,
      dataSourcePath: 'd',
      now: NOW,
    })
    expect(inbox.map((i) => i.id)).toEqual(before)
  })
})

describe('review: strict outgoing parse', () => {
  it('a brief with an extra inbox field is refused (INTERNAL) instead of leaking', async () => {
    const { guardIpcHandlerAsync } = await import('../ipc')
    const leaky = {
      generatedAt: NOW,
      workbook: { status: 'no-baseline' },
      inbox: {
        unreadCount: 1,
        items: [{ id: 'i', title: 't', source: 's', receivedAt: 1, body: 'LEAK' }],
      },
    }
    const result = await guardIpcHandlerAsync(
      async () =>
        await handleBriefRequest({
          senderUrl: 'file:///x',
          payload: {},
          navigationTargets: { appFileUrl: 'file:///x', devServerUrl: undefined } as never,
          readBrief: async () => leaky as never,
        }),
    )
    expect(result).toMatchObject({ ok: false, error: { code: 'INTERNAL' } })
    expect(JSON.stringify(result)).not.toContain('LEAK')
  })
})

describe('review: captureWorkbook / real filesystem edges', () => {
  let dir: string | undefined
  let db: DatabaseHandle | undefined
  afterEach(() => {
    db?.close()
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = undefined
    db = undefined
  })
  const setup = () => {
    dir = mkdtempSync(join(tmpdir(), 'brief-review-'))
    db = openDatabase(join(dir, 'app.db'))
    return { db, dir }
  }

  it('workbook.csv being a directory is file_missing, not an INTERNAL', async () => {
    const s = setup()
    mkdirSync(join(s.dir, 'workbook.csv'))
    const wb = await captureWorkbook(
      async () => await readWorkbookDelta({ db: s.db, dataSourcePath: s.dir, now: NOW }),
    )
    expect(wb).toEqual({ ok: false, code: 'file_missing' })
  })

  it('a dangling symlink workbook.csv is file_missing', async () => {
    const s = setup()
    symlinkSync(join(s.dir, 'nope.csv'), join(s.dir, 'workbook.csv'))
    const wb = await captureWorkbook(
      async () => await readWorkbookDelta({ db: s.db, dataSourcePath: s.dir, now: NOW }),
    )
    expect(wb).toEqual({ ok: false, code: 'file_missing' })
  })

  it('an unreadable file (EACCES) rethrows and so collapses to INTERNAL at the guard', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return
    const s = setup()
    const p = join(s.dir, 'workbook.csv')
    writeFileSync(p, 'id,text,amount_cents,updated_at\n', { mode: 0o000 })
    await expect(
      captureWorkbook(
        async () => await readWorkbookDelta({ db: s.db, dataSourcePath: s.dir, now: NOW }),
      ),
    ).rejects.toThrow()
  })

  it('the unread no-leak: expectedPath is the only path the renderer receives', async () => {
    const s = setup()
    const brief = composeBrief({
      workbook: await captureWorkbook(
        async () => await readWorkbookDelta({ db: s.db, dataSourcePath: s.dir, now: NOW }),
      ),
      inbox: [],
      dataSourcePath: s.dir,
      now: NOW,
    })
    expect(brief.workbook).toEqual({
      status: 'missing',
      reason: 'file_missing',
      expectedPath: join(s.dir, 'workbook.csv'),
    })
  })

  it('50k-row workbook: how long does one brief read take on the main thread?', async () => {
    const s = setup()
    const lines = ['id,text,amount_cents,updated_at']
    for (let i = 0; i < 50_000; i++) lines.push(`r${i},row ${i},${i * 7},2026-03-03T07:00:00Z`)
    writeFileSync(join(s.dir, 'workbook.csv'), `${lines.join('\n')}\n`)
    const t0 = performance.now()
    const wb = await captureWorkbook(
      async () => await readWorkbookDelta({ db: s.db, dataSourcePath: s.dir, now: NOW }),
    )
    const ms = performance.now() - t0
    console.info(`[review] 50k-row first read: ${ms.toFixed(0)} ms`, wb.ok ? wb.result.status : wb)
    expect(wb.ok).toBe(true)
    lines[5] = 'r4,changed,1,2026-03-03T07:00:00Z'
    writeFileSync(join(s.dir, 'workbook.csv'), `${lines.join('\n')}\n`)
    const t1 = performance.now()
    const second = await captureWorkbook(
      async () => await readWorkbookDelta({ db: s.db, dataSourcePath: s.dir, now: NOW + 1 }),
    )
    console.info(
      `[review] 50k-row second read (1 change): ${(performance.now() - t1).toFixed(0)} ms`,
      second.ok ? second.result.status : second,
    )
    expect(second.ok).toBe(true)
  }, 60_000)
})
