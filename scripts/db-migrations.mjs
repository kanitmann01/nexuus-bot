import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const root = fileURLToPath(new URL('..', import.meta.url))
const directory = join(root, 'src/main/database/migrations')
const meta = join(directory, 'meta')
const initial = '00000000-0000-0000-0000-000000000000'

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (cause) {
    throw new Error(`Cannot read ${path}. Restore its generated JSON.`, { cause })
  }
}

function checkLineage() {
  const { dialect, entries } = readJson(join(meta, '_journal.json'))
  if (dialect !== 'sqlite' || !Array.isArray(entries) || entries.length === 0) {
    throw new Error('Restore the SQLite migration entries in meta/_journal.json.')
  }
  const sqlFiles = new Set(readdirSync(directory).filter((name) => name.endsWith('.sql')))
  const snapshots = new Set(readdirSync(meta).filter((name) => name.endsWith('_snapshot.json')))
  const snapshotIds = new Set([initial])
  let previous = { timestamp: -1, id: initial, file: 'the SQLite origin' }

  for (const { idx, tag, when, version } of entries) {
    const number = String(idx).padStart(4, '0')
    if (
      !Number.isSafeInteger(idx) ||
      idx < 0 ||
      typeof tag !== 'string' ||
      !tag.startsWith(`${number}_`)
    ) {
      throw new Error(
        `Journal entry ${tag} has inconsistent index ${idx}. Restore its released index and tag.`,
      )
    }
    if (!Number.isSafeInteger(when) || when <= previous.timestamp) {
      throw new Error(
        `Migration ${tag} is not after ${previous.file}. Restore chronological journal order; assign a later timestamp only to an unshipped migration.`,
      )
    }
    if (!sqlFiles.delete(`${tag}.sql`)) {
      throw new Error(
        `Missing or repeated ${tag}.sql. Restore the migration's released SQL or regenerate the unshipped migration with pnpm db:generate.`,
      )
    }
    const file = `${number}_snapshot.json`
    if (!snapshots.delete(file)) {
      throw new Error(
        `Missing or repeated meta/${file} for ${tag}. Restore the snapshot, or run pnpm exec drizzle-kit generate on the matching schema in a scratch checkout. If its SQL matches ${tag}.sql, copy only the generated snapshot to meta/${file}.`,
      )
    }
    const snapshot = readJson(join(meta, file))
    if (
      snapshot.dialect !== dialect ||
      typeof version !== 'string' ||
      snapshot.version !== version ||
      typeof snapshot.id !== 'string' ||
      !snapshot.id ||
      snapshotIds.has(snapshot.id) ||
      snapshot.prevId !== previous.id
    ) {
      throw new Error(
        `Invalid lineage in meta/${file} for ${tag}. Restore or regenerate the snapshot from ${previous.file}; do not edit its IDs by hand.`,
      )
    }
    snapshotIds.add(snapshot.id)
    previous = { timestamp: when, id: snapshot.id, file: `meta/${file}` }
  }

  const untracked = [...sqlFiles, ...Array.from(snapshots, (name) => `meta/${name}`)]
  if (untracked.length > 0) {
    throw new Error(
      `Migration files missing from the journal: ${untracked.join(', ')}. Restore the complete migration or remove only unshipped leftovers and run pnpm db:generate.`,
    )
  }
  console.log(`Verified ${entries.length} SQLite migrations and their snapshots.`)
}

function generate(args) {
  const { values } = parseArgs({
    args,
    options: { name: { type: 'string' }, custom: { type: 'boolean' } },
  })
  if (values.name !== undefined && !/^[a-z0-9_-]{1,80}$/i.test(values.name)) {
    throw new Error('Use only letters, digits, underscores, and hyphens in a migration name.')
  }
  const kit = join(root, 'node_modules/drizzle-kit/bin.cjs')
  const result = spawnSync(
    process.execPath,
    [
      kit,
      'generate',
      ...(values.name ? ['--name', values.name] : []),
      ...(values.custom ? ['--custom'] : []),
    ],
    { cwd: root, stdio: 'inherit' },
  )
  if (result.error) throw result.error
  if (result.status !== 0)
    throw new Error(`Drizzle generation failed (${result.status ?? result.signal}).`)
}

try {
  const [command, ...args] = process.argv.slice(2)
  if (command !== 'generate' && (command !== 'check' || args.length > 0)) {
    throw new Error('Run pnpm db:check or pnpm db:generate [--name NAME] [--custom].')
  }
  checkLineage()
  if (command === 'generate') {
    generate(args)
    checkLineage()
  }
} catch (error) {
  console.error(`Database migrations: ${error.message}`)
  process.exitCode = 1
}
