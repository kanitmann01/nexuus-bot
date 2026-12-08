// @vitest-environment node
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { openDatabase } from '../../src/main/database/database.ts'
import { inboxItems, meta } from '../../src/main/database/schema.ts'
import { DEFAULT_CLOCK } from '../ts/corpus.ts'
import { utcDate } from '../ts/known-diffs.ts'
import { runHarness, targets } from '../ts/runner.ts'
import { createStoreTargets } from '../ts/store-targets.ts'

/**
 * The TypeScript half of the shadow run.
 *
 * `harness/shadow/run_shadow.py` copies a real data folder, generates the
 * corpus from its rows, writes the oracle goldens, and then runs this file with
 * the paths in the environment. When those are absent (the normal `pnpm test`
 * run) the suite is skipped: a shadow run needs real data and is never part of
 * the CI gate.
 *
 * The database is built from the same snapshot as the oracle's: bounded legacy
 * rows are imported into the TypeScript schema, then the real port functions
 * answer the corpus cases.
 */

interface LegacyCardRow {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly origin: string
  readonly status: string
  readonly created_ts: number
}

interface LegacySettingRow {
  readonly key: string
  readonly value: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const toCardRow = (value: unknown): LegacyCardRow => {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.title !== 'string' ||
    typeof value.body !== 'string' ||
    typeof value.origin !== 'string' ||
    typeof value.status !== 'string' ||
    typeof value.created_ts !== 'number'
  ) {
    throw new Error('an inbox row has an unexpected shape')
  }
  return {
    id: value.id,
    title: value.title,
    body: value.body,
    origin: value.origin,
    status: value.status,
    created_ts: value.created_ts,
  }
}

const toSettingRow = (value: unknown): LegacySettingRow => {
  if (!isRecord(value) || typeof value.key !== 'string' || typeof value.value !== 'string') {
    throw new Error('a settings row has an unexpected shape')
  }
  return { key: value.key, value: value.value }
}

const required = (name: string): string => {
  const value = process.env[name]
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is not set`)
  }
  return value
}

const enabled = [
  'NEXUUS_SHADOW_SNAPSHOT',
  'NEXUUS_SHADOW_TS_DATA',
  'NEXUUS_SHADOW_CORPUS',
  'NEXUUS_SHADOW_GOLDEN',
  'NEXUUS_SHADOW_KNOWN_DIFFS',
  'NEXUUS_SHADOW_RESULT',
].every((name) => (process.env[name] ?? '').length > 0)

describe.skipIf(!enabled)('shadow run against a copied data folder', () => {
  it('imports the bounded legacy rows and diffs the TS ports against the oracle goldens', () => {
    const snapshot = required('NEXUUS_SHADOW_SNAPSHOT')
    const tsData = required('NEXUUS_SHADOW_TS_DATA')
    const resultPath = required('NEXUUS_SHADOW_RESULT')
    const limit = Number(process.env.NEXUUS_SHADOW_LIMIT ?? '5')

    const handle = openDatabase(tsData)
    try {
      const legacyInbox = new Database(join(snapshot, 'inbox.sqlite3'), { readonly: true })
      let cards: LegacyCardRow[]
      try {
        const raw = legacyInbox
          .prepare(
            'SELECT id, title, body, origin, status, created_ts FROM cards ORDER BY created_ts DESC, id DESC LIMIT ?',
          )
          .all(limit)
        cards = raw.map(toCardRow)
      } finally {
        legacyInbox.close()
      }

      const legacySettings = new Database(join(snapshot, 'settings.sqlite3'), { readonly: true })
      let settings: LegacySettingRow[]
      try {
        const raw = legacySettings
          .prepare('SELECT key, value FROM settings ORDER BY key ASC LIMIT ?')
          .all(limit)
        settings = raw.map(toSettingRow)
      } finally {
        legacySettings.close()
      }

      if (cards.length > 0) {
        handle.orm
          .insert(inboxItems)
          .values(
            cards.map((card) => ({
              id: card.id,
              title: card.title,
              body: card.body,
              source: card.origin,
              // Truncated milliseconds, the same rule the oracle projection uses.
              receivedAt: new Date(Math.trunc(card.created_ts * 1000)),
              read: card.status !== 'waiting',
            })),
          )
          .run()
      }

      if (settings.length > 0) {
        handle.orm
          .insert(meta)
          .values(
            settings.map((setting) => ({
              key: setting.key,
              value: setting.value,
              updatedAt: new Date(DEFAULT_CLOCK * 1000),
            })),
          )
          .run()
      }

      const report = runHarness({
        corpusDir: required('NEXUUS_SHADOW_CORPUS'),
        goldenDir: required('NEXUUS_SHADOW_GOLDEN'),
        knownDiffsPath: required('NEXUUS_SHADOW_KNOWN_DIFFS'),
        registry: { ...targets, ...createStoreTargets(handle) },
        today: utcDate(),
      })

      mkdirSync(dirname(resultPath), { recursive: true })
      writeFileSync(resultPath, JSON.stringify(report, null, 2), 'utf8')

      expect(report.problems).toEqual([])
      expect(report.counts.fail).toBe(0)
      // Not vacuous: the two wired ports must actually have answered a case.
      expect(report.counts.pass).toBe(1 + settings.length)
      const statusById = new Map(report.cases.map((item) => [item.id, item.status]))
      expect(statusById.get('shadow-inbox-list')).toBe('pass')
      expect(
        [...statusById]
          .filter(([id]) => id.startsWith('shadow-meta-'))
          .every(([, status]) => status === 'pass'),
      ).toBe(true)
    } finally {
      handle.close()
    }
  })
})
