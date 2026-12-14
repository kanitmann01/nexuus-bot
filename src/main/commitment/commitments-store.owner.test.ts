// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import {
  addCommitment,
  editCommitmentText,
  listCommitments,
  reopenCommitment,
  setCommitmentStatus,
} from './commitments-store'

const directories: string[] = []
const handles: DatabaseHandle[] = []
const fresh = (): DatabaseHandle => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-owner-commitments-'))
  directories.push(dir)
  const handle = openDatabase(dir)
  handles.push(handle)
  return handle
}
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const NOW = 1_772_611_200_000

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('owner commitment actions (direct, no proposal)', () => {
  it('edits the text of an open commitment and refuses terminal rows', () => {
    const db = fresh()
    expect(addCommitment(db, { text: 'Book the room', id: id(1), now: NOW }).ok).toBe(true)
    const edited = editCommitmentText(db, {
      id: id(1),
      text: '  Book   the bigger room ',
      now: NOW + 1,
    })
    expect(edited).toEqual({
      ok: true,
      data: {
        id: id(1),
        text: 'Book the bigger room',
        status: 'active',
        createdAt: NOW,
        updatedAt: NOW + 1,
      },
    })
    expect(editCommitmentText(db, { id: id(1), text: '   ', now: NOW + 2 })).toEqual({
      ok: false,
      error: { code: 'COMMITMENT_EMPTY', message: expect.any(String) },
    })
    expect(editCommitmentText(db, { id: id(99), text: 'Nope', now: NOW + 2 })).toEqual({
      ok: false,
      error: { code: 'COMMITMENT_NOT_FOUND', message: expect.any(String) },
    })
    expect(setCommitmentStatus(db, { id: id(1), status: 'done', now: NOW + 3 }).ok).toBe(true)
    expect(editCommitmentText(db, { id: id(1), text: 'Too late', now: NOW + 4 })).toEqual({
      ok: false,
      error: { code: 'COMMITMENT_NOT_ACTIVE', message: expect.any(String) },
    })
  })

  it('set aside and reopen round-trips, with an idempotent refusal when already open', () => {
    const db = fresh()
    addCommitment(db, { text: 'Send the pack', id: id(1), now: NOW })
    expect(setCommitmentStatus(db, { id: id(1), status: 'dismissed', now: NOW + 1 }).ok).toBe(true)
    const reopened = reopenCommitment(db, { id: id(1), now: NOW + 2 })
    expect(reopened.ok && reopened.data.status).toBe('active')
    expect(reopened.ok && reopened.data.updatedAt).toBe(NOW + 2)
    expect(reopenCommitment(db, { id: id(1), now: NOW + 3 })).toEqual({
      ok: false,
      error: { code: 'COMMITMENT_NOT_ACTIVE', message: expect.any(String) },
    })
    expect(reopenCommitment(db, { id: id(77), now: NOW + 3 })).toEqual({
      ok: false,
      error: { code: 'COMMITMENT_NOT_FOUND', message: expect.any(String) },
    })
    const listed = listCommitments(db)
    expect(listed.ok && listed.data.map((row) => row.status)).toEqual(['active'])
  })

  it('done commitments can be reopened by the same direct path', () => {
    const db = fresh()
    addCommitment(db, { text: 'File the notes', id: id(1), now: NOW })
    setCommitmentStatus(db, { id: id(1), status: 'done', now: NOW + 1 })
    const reopened = reopenCommitment(db, { id: id(1), now: NOW + 2 })
    expect(reopened.ok && reopened.data.status).toBe('active')
  })
})
