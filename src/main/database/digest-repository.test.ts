// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from './database'
import { countTrailChangesSince, getLatestDigest, saveDigest } from './digest-repository'

const directories: string[] = []
const handles: DatabaseHandle[] = []

const freshDb = (): DatabaseHandle => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-digest-repo-'))
  directories.push(dir)
  const database = openDatabase(join(dir, 'app'))
  handles.push(database)
  return database
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const digestCount = (database: DatabaseHandle): number =>
  (
    database.sqlite.prepare('SELECT count(*) AS count FROM agent_digest').get() as {
      count: number
    }
  ).count

const seedFeedback = (database: DatabaseHandle, id: string, action: string, createdAt: number) => {
  database.sqlite
    .prepare(
      `INSERT INTO feedback_events (id, kind, action, item_id, proposal_id, created_at)
       VALUES (?, 'decision', ?, ?, ?, ?)`,
    )
    .run(id, action, `target-${id}`, `proposal-${id}`, createdAt)
}

const seedActivity = (
  database: DatabaseHandle,
  id: string,
  action: string,
  ts: number,
  routine: boolean,
) => {
  database.sqlite
    .prepare(
      `INSERT INTO activity_events (id, ts, kind, action, target, status, routine)
       VALUES (?, ?, 'Mail', ?, ?, 'ok', ?)`,
    )
    .run(id, ts, action, `target-${id}`, routine ? 1 : 0)
}

describe('digest store', () => {
  it('answers none before the first write', () => {
    const database = freshDb()
    expect(getLatestDigest(database.sqlite)).toBeNull()
  })

  it('round-trips a saved digest', () => {
    const database = freshDb()
    saveDigest(database.sqlite, {
      day: '2026-06-01',
      text: 'Desk digest for 2026-06-01.',
      writtenAt: 1000,
    })
    expect(getLatestDigest(database.sqlite)).toEqual({
      day: '2026-06-01',
      writtenAt: 1000,
      text: 'Desk digest for 2026-06-01.',
    })
  })

  it('replaces on a same-day rerun so the count stays 1', () => {
    const database = freshDb()
    saveDigest(database.sqlite, { day: '2026-06-01', text: 'first', writtenAt: 1000 })
    saveDigest(database.sqlite, { day: '2026-06-01', text: 'second', writtenAt: 2000 })
    expect(digestCount(database)).toBe(1)
    expect(getLatestDigest(database.sqlite)).toEqual({
      day: '2026-06-01',
      writtenAt: 2000,
      text: 'second',
    })
  })

  it('replaces on a new day so the count stays 1', () => {
    const database = freshDb()
    saveDigest(database.sqlite, { day: '2026-06-01', text: 'first', writtenAt: 1000 })
    saveDigest(database.sqlite, { day: '2026-06-02', text: 'next day', writtenAt: 3000 })
    expect(digestCount(database)).toBe(1)
    expect(getLatestDigest(database.sqlite)?.day).toBe('2026-06-02')
  })
})

describe('countTrailChangesSince', () => {
  it('counts only rows strictly after since, excludes routine, includes decisions', () => {
    const database = freshDb()
    seedFeedback(database, 'f-before', 'accept', 500)
    seedFeedback(database, 'f-after', 'accept', 1500)
    seedActivity(database, 'a-before', 'file', 900, false)
    seedActivity(database, 'a-after', 'file', 2000, false)
    seedActivity(database, 'a-routine', 'pass', 2500, true)
    seedActivity(database, 'a-at-since', 'dismiss', 1000, false)

    const result = countTrailChangesSince(database.sqlite, 1000)
    expect(result.count).toBe(2)
    expect(result.actions).toEqual(['file', 'accept'])
  })

  it('names at most three distinct actions, newest first, never targets', () => {
    const database = freshDb()
    seedActivity(database, 'a1', 'accept', 1100, false)
    seedActivity(database, 'a2', 'dismiss', 1200, false)
    seedActivity(database, 'a3', 'snooze', 1300, false)
    seedActivity(database, 'a4', 'accept', 1400, false)
    seedFeedback(database, 'f1', 'restore', 1500)
    seedActivity(database, 'a5', 'file', 1600, false)

    const result = countTrailChangesSince(database.sqlite, 0)
    expect(result.count).toBe(6)
    expect(result.actions).toEqual(['file', 'restore', 'accept'])
    for (const action of result.actions) {
      expect(action).not.toContain('target-')
    }
  })

  it('counts everything from epoch when since is 0 and reports none for an empty window', () => {
    const database = freshDb()
    expect(countTrailChangesSince(database.sqlite, 0)).toEqual({ count: 0, actions: [] })
    seedActivity(database, 'a1', 'file', 10, false)
    expect(countTrailChangesSince(database.sqlite, 0).count).toBe(1)
    expect(countTrailChangesSince(database.sqlite, 10)).toEqual({ count: 0, actions: [] })
  })
})
