// @vitest-environment node
// Minimal #41 AC6 coverage: the receipt and the read flag commit together, and
// a replayed proposal can never write a second receipt or a second read.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from './database'
import { executeMarkRead } from './inbox-repository'
import { inboxItems } from './schema'

const PROPOSAL = '00000000-0000-4000-8000-000000000001'
const executedAt = new Date('2026-12-09T00:00:00.000Z')

let tmp: string
let db: DatabaseHandle

const seed = (): void => {
  db.orm
    .insert(inboxItems)
    .values({
      id: 'welcome',
      title: 'Welcome',
      body: 'body',
      source: 'Nexuus',
      receivedAt: executedAt,
      read: false,
    })
    .run()
}

const receipts = (): number =>
  (db.sqlite.prepare('SELECT count(*) AS n FROM action_receipts').get() as { n: number }).n
const readFlag = (): number =>
  (db.sqlite.prepare("SELECT read FROM inbox_items WHERE id = 'welcome'").get() as { read: number })
    .read

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'nexuus-receipt-'))
  db = openDatabase(tmp)
  seed()
})
afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

describe('action receipt', () => {
  it('rolls the receipt back when the read update fails after it', () => {
    // pins: no partial write - a failure after the first write leaves neither effect
    db.sqlite.exec(`
      CREATE TRIGGER refuse_mark_read BEFORE UPDATE ON inbox_items
      BEGIN SELECT RAISE(ABORT, 'injected rollback'); END;
    `)
    expect(() =>
      executeMarkRead(db, { proposalId: PROPOSAL, itemId: 'welcome', executedAt }),
    ).toThrow()
    expect(receipts()).toBe(0)
    expect(readFlag()).toBe(0)
  })

  it('a replay writes no second receipt and performs no second read, even unread again after reopen', () => {
    // pins: the receipt is the tombstone - neither the read flag nor memory blocks a replay
    db.sqlite.exec(`
      CREATE TABLE inbox_update_audit (n INTEGER NOT NULL);
      INSERT INTO inbox_update_audit VALUES (0);
      CREATE TRIGGER count_inbox_update AFTER UPDATE ON inbox_items
      BEGIN UPDATE inbox_update_audit SET n = n + 1; END;
    `)
    const updates = (): number =>
      (db.sqlite.prepare('SELECT n FROM inbox_update_audit').get() as { n: number }).n

    expect(executeMarkRead(db, { proposalId: PROPOSAL, itemId: 'welcome', executedAt })).toBe(
      'executed',
    )
    expect(updates()).toBe(1)
    // Make the conditional UPDATE eligible again: only the receipt can refuse this.
    db.sqlite.prepare('UPDATE inbox_items SET read = 0 WHERE id = ?').run('welcome')
    db.sqlite.prepare('UPDATE inbox_update_audit SET n = 0').run()
    expect(executeMarkRead(db, { proposalId: PROPOSAL, itemId: 'welcome', executedAt })).toBe(
      'unavailable',
    )
    expect(receipts()).toBe(1)
    expect(updates()).toBe(0)
    expect(readFlag()).toBe(0)

    // The tombstone survives a close/reopen; no in-memory gate is involved.
    db.close()
    db = openDatabase(tmp)
    expect(executeMarkRead(db, { proposalId: PROPOSAL, itemId: 'welcome', executedAt })).toBe(
      'unavailable',
    )
    expect(receipts()).toBe(1)
    expect(readFlag()).toBe(0)
  })
})
