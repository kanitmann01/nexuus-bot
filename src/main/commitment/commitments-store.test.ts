// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_COMMITMENT_TEXT } from '../../shared/commitment'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { getSetting, setSetting } from '../database/settings-repository'
import {
  addCommitment,
  COMMITMENTS_SETTING_KEY,
  listCommitments,
  MAX_ACTIVE_COMMITMENTS,
  MAX_COMMITMENTS,
  normalizeCommitmentText,
  setCommitmentStatus,
} from './commitments-store'

const directories: string[] = []
const handles: DatabaseHandle[] = []

const directory = (): string => {
  const created = mkdtempSync(join(tmpdir(), 'nexuus-commitments-'))
  directories.push(created)
  return created
}

const fresh = (dir = directory()): DatabaseHandle => {
  const handle = openDatabase(dir)
  handles.push(handle)
  return handle
}

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const NOW = 1_772_611_200_000

const unwrap = <T>(result: { ok: true; data: T } | { ok: false; error: { code: string } }): T => {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`)
  return result.data
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('commitments store: an empty data folder', () => {
  it('lists nothing and writes nothing', () => {
    const db = fresh()
    expect(unwrap(listCommitments(db))).toEqual([])
    expect(getSetting(db, COMMITMENTS_SETTING_KEY)).toBeNull()
  })
})

describe('commitments store: text', () => {
  it('trims and folds a pasted paragraph into one line', () => {
    expect(normalizeCommitmentText('  Call  Priya\n\nabout the renewal  ')).toBe(
      'Call Priya about the renewal',
    )
  })

  it('keeps unicode and counts the cap in code points, not UTF-16 units', () => {
    const db = fresh()
    // 280 emoji are 560 UTF-16 units: a code-unit cap would refuse this.
    const text = '👍'.repeat(MAX_COMMITMENT_TEXT)
    const saved = unwrap(addCommitment(db, { text, id: id(1), now: NOW }))
    expect(saved.text).toBe(text)
  })

  it('names blank text and overlong text with their own codes', () => {
    const db = fresh()
    expect(addCommitment(db, { text: '   ', id: id(3), now: NOW })).toEqual({
      ok: false,
      error: { code: 'COMMITMENT_EMPTY', message: expect.any(String) },
    })
    expect(
      addCommitment(db, { text: 'x'.repeat(MAX_COMMITMENT_TEXT + 1), id: id(3), now: NOW }),
    ).toEqual({
      ok: false,
      error: { code: 'COMMITMENT_TOO_LONG', message: expect.any(String) },
    })
  })
})

describe('commitments store: add, complete, dismiss', () => {
  it('survives a relaunch: a second handle on the same folder sees every row', () => {
    const dir = directory()
    const first = fresh(dir)
    unwrap(addCommitment(first, { text: 'Send the invoice', id: id(1), now: NOW }))
    unwrap(addCommitment(first, { text: 'Book the venue', id: id(2), now: NOW + 1 }))
    first.close()
    handles.splice(handles.indexOf(first), 1)

    const second = fresh(dir)
    expect(unwrap(listCommitments(second)).map((row) => [row.text, row.status])).toEqual([
      ['Send the invoice', 'active'],
      ['Book the venue', 'active'],
    ])
  })

  it('completes an active commitment, keeping when it was made', () => {
    const db = fresh()
    unwrap(addCommitment(db, { text: 'Send the invoice', id: id(1), now: NOW }))
    const done = unwrap(setCommitmentStatus(db, { id: id(1), status: 'done', now: NOW + 500 }))
    expect(done).toMatchObject({ status: 'done', createdAt: NOW, updatedAt: NOW + 500 })
    expect(unwrap(listCommitments(db))).toEqual([done])
  })

  it('dismisses an active commitment and keeps the row', () => {
    const db = fresh()
    unwrap(addCommitment(db, { text: 'Book the venue', id: id(2), now: NOW }))
    unwrap(setCommitmentStatus(db, { id: id(2), status: 'dismissed', now: NOW + 1 }))
    expect(unwrap(listCommitments(db)).map((row) => row.status)).toEqual(['dismissed'])
  })

  it('refuses an unknown id and a row that is no longer active', () => {
    const db = fresh()
    unwrap(addCommitment(db, { text: 'Send the invoice', id: id(1), now: NOW }))
    expect(setCommitmentStatus(db, { id: id(9), status: 'done', now: NOW })).toEqual({
      ok: false,
      error: { code: 'COMMITMENT_NOT_FOUND', message: expect.any(String) },
    })
    unwrap(setCommitmentStatus(db, { id: id(1), status: 'done', now: NOW }))
    expect(setCommitmentStatus(db, { id: id(1), status: 'dismissed', now: NOW })).toEqual({
      ok: false,
      error: { code: 'COMMITMENT_NOT_ACTIVE', message: expect.any(String) },
    })
  })

  it('caps open commitments and the list as a whole', () => {
    const db = fresh()
    for (let n = 0; n < MAX_ACTIVE_COMMITMENTS; n += 1) {
      unwrap(addCommitment(db, { text: `commitment ${n}`, id: id(n), now: NOW }))
    }
    expect(addCommitment(db, { text: 'one too many', id: id(999), now: NOW })).toEqual({
      ok: false,
      error: { code: 'COMMITMENT_LIMIT', message: expect.any(String) },
    })

    // Finish them all: the active cap frees up, the whole-list cap does not.
    for (let n = 0; n < MAX_ACTIVE_COMMITMENTS; n += 1) {
      unwrap(setCommitmentStatus(db, { id: id(n), status: 'done', now: NOW }))
    }
    unwrap(addCommitment(db, { text: 'next up', id: id(1000), now: NOW }))
    const full = {
      version: 1,
      commitments: Array.from({ length: MAX_COMMITMENTS }, (_, n) => ({
        id: id(n),
        text: `filler ${n}`,
        status: 'done' as const,
        createdAt: NOW,
        updatedAt: NOW,
      })),
    }
    setSetting(db, COMMITMENTS_SETTING_KEY, JSON.stringify(full))
    // A full history of finished rows makes room instead of locking the store.
    unwrap(addCommitment(db, { text: 'beyond the list', id: id(1001), now: NOW }))
    const after = unwrap(listCommitments(db))
    expect(after).toHaveLength(MAX_COMMITMENTS)
    expect(after.at(-1)?.text).toBe('beyond the list')
    // The oldest terminal row was pruned; the newest history stays.
    expect(after.some((row) => row.id === id(0))).toBe(false)
    expect(after.some((row) => row.id === id(MAX_COMMITMENTS - 1))).toBe(true)
  })
})

describe('commitments store: a database that cannot be read', () => {
  it('reports it as unavailable instead of throwing or reading empty', () => {
    const db = fresh()
    db.close()
    handles.splice(handles.indexOf(db), 1)
    expect(listCommitments(db)).toEqual({
      ok: false,
      error: { code: 'COMMITMENTS_UNAVAILABLE', message: expect.any(String) },
    })
    expect(addCommitment(db, { text: 'new', id: id(1), now: NOW })).toEqual({
      ok: false,
      error: { code: 'COMMITMENTS_UNAVAILABLE', message: expect.any(String) },
    })
  })
})

describe('commitments store: a document it cannot trust', () => {
  it.each([
    ['not json', '{'],
    ['wrong version', JSON.stringify({ version: 2, commitments: [] })],
    ['a row of the wrong shape', JSON.stringify({ version: 1, commitments: [{ id: 'x' }] })],
    [
      'a row longer than the cap',
      JSON.stringify({
        version: 1,
        commitments: [
          {
            id: id(1),
            text: 'x'.repeat(MAX_COMMITMENT_TEXT + 1),
            status: 'active',
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
      }),
    ],
  ])('reports %s as unavailable and never replaces it', (_name, raw) => {
    const db = fresh()
    setSetting(db, COMMITMENTS_SETTING_KEY, raw)
    expect(listCommitments(db)).toEqual({
      ok: false,
      error: { code: 'COMMITMENTS_UNAVAILABLE', message: expect.any(String) },
    })
    expect(addCommitment(db, { text: 'new', id: id(1), now: NOW })).toEqual({
      ok: false,
      error: { code: 'COMMITMENTS_UNAVAILABLE', message: expect.any(String) },
    })
    expect(getSetting(db, COMMITMENTS_SETTING_KEY)).toBe(raw)
  })
})
