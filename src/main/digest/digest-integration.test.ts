// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { inboxItems } from '../database/schema'
import { composeWorkView } from '../work/work-view'
import { addCommitment, listCommitments } from './commitments-store'
import { composeDigest } from './compose-digest'

const directories: string[] = []
const handles: DatabaseHandle[] = []
const NOW = 1_772_611_200_000

const fresh = (): { db: DatabaseHandle; dataSourcePath: string } => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-digest-'))
  directories.push(directory)
  const dataSourcePath = join(directory, 'source')
  const db = openDatabase(join(directory, 'app-data'))
  handles.push(db)
  return { db, dataSourcePath }
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const readDigest = async (db: DatabaseHandle, dataSourcePath: string) => {
  const listed = listCommitments(db)
  if (!listed.ok) throw new Error(listed.error.code)
  const view = await composeWorkView({ database: db, dataSourcePath, now: NOW })
  return composeDigest({ commitments: listed.data, view, now: NOW })
}

describe('the digest over the real stores', () => {
  it('is empty, not an error, on an empty data folder', async () => {
    const { db, dataSourcePath } = fresh()
    const digest = await readDigest(db, dataSourcePath)
    expect(digest.commitments).toEqual([])
    expect(digest.changes).toEqual([])
    expect(digest.note).toContain('Nothing in your digest yet.')
  })

  it('lists an added commitment and an unread message together', async () => {
    const { db, dataSourcePath } = fresh()
    addCommitment(db, {
      text: 'Send the invoice',
      id: '00000000-0000-4000-8000-000000000001',
      now: NOW,
    })
    db.orm
      .insert(inboxItems)
      .values({
        id: 'mail-1',
        title: 'Renewal question',
        body: 'Can you send the renewal?',
        source: 'mail',
        receivedAt: new Date(NOW - 1000),
        read: false,
      })
      .run()

    const digest = await readDigest(db, dataSourcePath)
    expect(digest.commitments.map((row) => row.text)).toEqual(['Send the invoice'])
    expect(digest.changes.map((row) => row.title)).toEqual(['Renewal question'])
    expect(digest.note).toBe(
      '1 commitment and 1 change in your digest. The workbook and the calendar are not available, so this is partial.',
    )
  })
})
