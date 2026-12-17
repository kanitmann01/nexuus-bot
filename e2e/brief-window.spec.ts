import { closeSync, ftruncateSync, mkdirSync, openSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import Database from 'better-sqlite3'
import {
  briefRoot,
  collapse,
  launch,
  type RendererGlobal,
  unreadLine,
  WORKBOOK_V1,
  WORKBOOK_V2,
} from './brief-fixtures'
import { enterDesk, passLocalProfileGate } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const DAY_MS = 24 * 60 * 60 * 1000
/** One byte over the reader's 20 MiB cap (MAX_WORKBOOK_BYTES); sparse where the OS allows. */
const OVERSIZE_BYTES = 20 * 1024 * 1024 + 1

const writeOversize = (path: string): void => {
  const fd = openSync(path, 'w')
  try {
    ftruncateSync(fd, OVERSIZE_BYTES)
  } finally {
    closeSync(fd)
  }
}

/** Opens the profile's real database while the app is closed. */
const withDb = <T>(userDataDir: string, run: (db: Database.Database) => T): T => {
  const db = new Database(join(userDataDir, 'data', 'nexuus.db'))
  try {
    return run(db)
  } finally {
    db.close()
  }
}

/** Cold-open assertion: the desk (never Arrival) with the brief in the given state. */
const expectBrief = async (window: Page, state: string, texts: readonly string[]) => {
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
  const root = briefRoot(window)
  await expect(root).toHaveAttribute('data-brief-state', state)
  for (const text of texts) {
    const unread = /^(\d+) unread$/.exec(text)
    if (unread) await expect(unreadLine(root, Number(unread[1]))).toBeVisible()
    else await expect(root).toContainText(text)
  }
  return root
}
// The brief body copy (desk-view.tsx); 'could not be read' alone also matches the sr-only announcement.
// The whole-call data-brief-state="error" path is deliberately not exercised here: it cannot be
// provoked in the packaged app without a production seam, and the renderer unit tests cover it.
const BODY_COPY = 'could not be read. Check the file size and format'
const INBOX = ['Inbox', '2 unread', 'Welcome to Nexuus']
const CHANGES = ['1 added', '1 changed', '1 removed']

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('24h delta semantics survive restarts and are per data source; renderer loads are file: only and no model ledger table exists', async ({}) => {
  const userDataDir = makeUserDataDir()
  const sourceB = join(userDataDir, 'other-source')

  try {
    // Launch 1: arrival only, to learn the default data-source folder.
    let sourceA = ''
    const first = await launch(userDataDir)
    try {
      const window = await first.firstWindow()
      await enterDesk(window, 'sk-e2e-window')
      await expectBrief(window, 'first-look-missing', INBOX)
      sourceA = await window.evaluate(async () => {
        const envelope = await (globalThis as RendererGlobal).desk?.getDataSource()
        if (!envelope?.ok) throw new Error('data-source:get failed')
        return envelope.data.path
      })
    } finally {
      await first.close()
    }
    const workbookA = join(sourceA, 'workbook.csv')

    // Launches 2-3: V1 is a first look, then V2 shows the real delta against the V1 snapshot.
    for (const [workbook, state, texts] of [
      [WORKBOOK_V1, 'no-baseline', ['First look', ...INBOX]],
      [WORKBOOK_V2, 'ok-changes-uncovered', ['less than 24 hours', ...CHANGES, ...INBOX]],
    ] as const) {
      writeFileSync(workbookA, workbook)
      const app = await launch(userDataDir)
      try {
        const window = await app.firstWindow()
        await passLocalProfileGate(window)
        await expectBrief(window, state, texts)
      } finally {
        await app.close()
      }
    }

    // Age only the V1 snapshot to 48h, leaving the reader's own rows intact.
    withDb(userDataDir, (db) => {
      const rows = db.prepare('select captured_at from workbook_snapshots').all()
      expect(rows).toHaveLength(2)
      db.prepare(
        'update workbook_snapshots set captured_at = ? where captured_at = (select min(captured_at) from workbook_snapshots)',
      ).run(Date.now() - 2 * DAY_MS)
    })

    // Launch 4: the same V2, now against a baseline 48h old. That is beyond
    // the one-hour tolerance past the 24h edge, so the brief must name the
    // baseline time instead of claiming the last 24 hours (#277).
    writeFileSync(workbookA, WORKBOOK_V2)
    const covered = await launch(userDataDir)
    try {
      const window = await covered.firstWindow()
      await passLocalProfileGate(window)
      const root = await expectBrief(window, 'ok-changes-uncovered', [
        'Since ',
        ...CHANGES,
        ...INBOX,
      ])
      await expect(root).not.toContainText('In the last 24 hours')
      await expect(root).not.toContainText('less than 24 hours')
      const text = collapse((await root.textContent()) ?? '')
      const order = ['Edit row', 'New row', 'Gone row'].map((label) => text.lastIndexOf(label))
      expect(order).toEqual([...order].sort((a, b) => a - b))
      expect(order[0]).toBeGreaterThanOrEqual(0)
      for (const money of ['+1.50', '12.50', '-45.50']) expect(text).toContain(money)
    } finally {
      await covered.close()
    }

    // Launch 5: V1 again matches the 48h baseline, so empty but honestly not
    // a covered 24h window (#277). Then #104: another source has its own baseline.
    writeFileSync(workbookA, WORKBOOK_V1)
    mkdirSync(sourceB, { recursive: true })
    writeFileSync(join(sourceB, 'workbook.csv'), WORKBOOK_V2)
    const app = await launch(userDataDir)
    try {
      const window = await app.firstWindow()
      await passLocalProfileGate(window)
      await expectBrief(window, 'ok-empty-uncovered', ['Nothing changed since', ...INBOX])
      await expect(window.locator('[data-brief-state]')).not.toContainText(
        'Nothing changed in the last 24 hours',
      )

      // Control, not a guarantee: this hook only sees the default session's renderer loads. CSP
      // blocks renderer egress before it fires and main-process Node fetch never reaches it.
      await app.evaluate(({ session }) => {
        const seen: string[] = []
        ;(globalThis as { __requests?: string[] }).__requests = seen
        session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
          seen.push(details.url)
          callback({})
        })
      })
      const switchSource = (path: string) =>
        window.evaluate(async (target) => {
          const envelope = await (globalThis as RendererGlobal).desk?.setDataSource(target)
          if (!envelope?.ok) throw new Error('data-source:set failed')
        }, path)

      await switchSource(sourceB)
      await window.reload()
      // B holds V2 but has no snapshot of its own: a first look, not a delta against A's snapshots.
      await expectBrief(window, 'no-baseline', ['First look', ...INBOX])
      await switchSource(sourceA)
      await window.reload()
      await expectBrief(window, 'ok-empty-uncovered', ['Nothing changed since', ...INBOX])

      const requests = await app.evaluate(
        () => (globalThis as { __requests?: string[] }).__requests ?? [],
      )
      expect(requests.length).toBeGreaterThan(0)
      expect(requests.filter((url) => !url.startsWith('file:'))).toEqual([])
    } finally {
      await app.close()
    }

    // No model traffic ledger exists on this base (migration 0005 is not here yet); if it
    // appears, the whole flow above must have left it empty.
    const modelCalls = withDb(userDataDir, (db) => {
      const table = db.prepare("select name from sqlite_master where name = 'model_calls'").get()
      return table
        ? (db.prepare('select count(*) as n from model_calls').get() as { n: number }).n
        : 'no-table'
    })
    expect(['no-table', 0]).toContain(modelCalls)
  } finally {
    removeUserDataDir(userDataDir)
  }
})

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('degraded desk states: missing, over-size and malformed workbooks show copy and a working Retry', async ({}) => {
  const userDataDir = makeUserDataDir()

  try {
    const retry = (window: Page) => window.getByRole('button', { name: 'Retry' })
    const expectDegraded = async (window: Page, state: string, texts: readonly string[]) => {
      const root = await expectBrief(window, state, [...texts, 'Inbox', '2 unread'])
      await expect(retry(window)).toBeVisible()
      // #217: the missing connection is calm, not a red narrative alert.
      await root.getByRole('button', { name: 'Write AI summary' }).click()
      await expect(root).toContainText('without a connection')
      await expect(window.getByRole('alert')).toHaveCount(0)
      return root
    }

    // Launch 1: first run, no workbook. Honest first-look guidance, not an error or a brief.
    const first = await launch(userDataDir)
    let workbook = ''
    try {
      const window = await first.firstWindow()
      await enterDesk(window, 'sk-e2e-degraded')
      const root = await expectDegraded(window, 'first-look-missing', ['workbook not found'])
      await expect(root).not.toContainText('Since ')
      await expect(root).not.toContainText('changed')
      const sourcePath = await window.evaluate(async () => {
        const envelope = await (globalThis as RendererGlobal).desk?.getDataSource()
        if (!envelope?.ok) throw new Error('data-source:get failed')
        return envelope.data.path
      })
      workbook = join(sourcePath, 'workbook.csv')

      // Retry with the file still missing stays degraded; after the file appears it shows the brief.
      await retry(window).click()
      await expectDegraded(window, 'first-look-missing', ['workbook not found'])
      writeFileSync(workbook, WORKBOOK_V1)
      await retry(window).click()
      await expectBrief(window, 'no-baseline', ['First look', 'Opening brief'])
      // #217: an unconfigured connection is calm, not a retryable error.
      await expect(retry(window)).toHaveCount(0)
    } finally {
      await first.close()
    }

    // Launch 2: cold open onto an over-size workbook; then malformed; each recovers via Retry.
    writeOversize(workbook)
    const second = await launch(userDataDir)
    try {
      const window = await second.firstWindow()
      await passLocalProfileGate(window)
      await expectDegraded(window, 'invalid', [BODY_COPY])
      // The brief copy is shared with malformed CSV; the workbook channel tells the causes apart.
      const refusal = await window.evaluate(async () => {
        const envelope = await (globalThis as RendererGlobal).desk?.getWorkbookDelta()
        return envelope?.ok === false ? envelope.error.message : 'unexpected success'
      })
      expect(refusal).toBe('The workbook is too large.')
      await retry(window).click()
      await expectDegraded(window, 'invalid', [BODY_COPY])

      writeFileSync(workbook, WORKBOOK_V1)
      await retry(window).click()
      await expectBrief(window, 'ok-empty-uncovered', ['Nothing changed since', 'Opening brief'])
      // #217: no retry for a missing connection.
      await expect(retry(window)).toHaveCount(0)

      writeFileSync(workbook, 'not,a,valid,header\n')
      await window.reload()
      await expectDegraded(window, 'invalid', [BODY_COPY])
      writeFileSync(workbook, WORKBOOK_V2)
      await retry(window).click()
      await expectBrief(window, 'ok-changes-uncovered', [...CHANGES, 'Opening brief'])
    } finally {
      await second.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
