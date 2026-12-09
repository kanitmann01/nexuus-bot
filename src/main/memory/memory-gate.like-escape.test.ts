// @vitest-environment node
// Recall treats the query as literal text: `%`, `_` and the escape character
// `!` are not LIKE wildcards. Decoy rows only match if a wildcard leaks through.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { createModelCallLedger } from '../model/model-call-ledger'
import { createMemoryGate, type MemoryRecord } from './memory-gate'

let dir: string
let db: DatabaseHandle
let gate: ReturnType<typeof createMemoryGate>
let seq = 0

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'memory-like-'))
  db = openDatabase(dir)
  gate = createMemoryGate({ database: db, ledger: createModelCallLedger(db) })
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const remember = (content: string): void => {
  const id = `ev-${++seq}`
  db.sqlite
    .prepare(
      'INSERT INTO feedback_events (id, kind, action, item_id, proposal_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(id, 'accepted', 'inbox.mark_read', 'welcome', id, Date.now())
  const result = gate.request({
    op: 'remember',
    actor: 'agent',
    kind: 'belief',
    content,
    reason: 'seed',
    evidence: [id],
  })
  if (!result.ok) throw new Error(`seed failed: ${content}`)
}

const recall = (query: string): string[] => {
  const result = gate.request({ op: 'recall', actor: 'agent', query, reason: 'search' })
  if (!result.ok) throw new Error('recall failed')
  return (result.data as readonly MemoryRecord[]).map((row) => row.content).sort()
}

describe('memory recall escapes LIKE wildcards', () => {
  it('matches a literal underscore only, not any single character', () => {
    for (const text of ['file_name notes', 'filename notes', 'fileXname notes']) remember(text)
    expect(recall('file_name')).toEqual(['file_name notes'])
    expect(recall('_')).toEqual(['file_name notes'])
  })

  it('matches a literal percent only, not any run of characters', () => {
    for (const text of ['gain 50% today', 'gain 50 today', 'gain 5000 today']) remember(text)
    expect(recall('50%')).toEqual(['gain 50% today'])
    expect(recall('%')).toEqual(['gain 50% today'])
    expect(recall('50% t')).toEqual(['gain 50% today'])
  })

  it('matches the escape character itself literally', () => {
    for (const text of ['wow! great', 'wow great', 'wowX great']) remember(text)
    expect(recall('wow!')).toEqual(['wow! great'])
    expect(recall('!')).toEqual(['wow! great'])
    expect(recall('! g')).toEqual(['wow! great'])
  })

  it('handles the escape character combined with wildcards', () => {
    for (const text of ['a!%b', 'a!Xb', 'a!bb', 'a%b', 'a!_b', 'a!ab']) remember(text)
    expect(recall('a!%b')).toEqual(['a!%b'])
    expect(recall('!%')).toEqual(['a!%b'])
    expect(recall('a!_b')).toEqual(['a!_b'])
    expect(recall('!_')).toEqual(['a!_b'])
  })

  it('still finds ordinary substrings and returns everything for an empty query', () => {
    for (const text of ['alpha beta', 'gamma']) remember(text)
    expect(recall('pha b')).toEqual(['alpha beta'])
    expect(recall('')).toEqual(['alpha beta', 'gamma'])
  })
})
