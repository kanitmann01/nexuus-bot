// @vitest-environment node
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { StudioPluginDraft } from '../../shared/studio'
import {
  createStudioStore,
  STUDIO_STORE_FILE_NAME,
  type StudioStore,
  StudioStoreError,
  type StudioStoreOptions,
} from './studio-store'

const directories: string[] = []

const freshStore = (
  options: StudioStoreOptions = {},
): { store: StudioStore; directory: string } => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-studio-'))
  directories.push(directory)
  return { store: createStudioStore(directory, options), directory }
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const draft = (overrides: Partial<StudioPluginDraft> = {}): StudioPluginDraft => ({
  id: 'studio-demo',
  name: 'Studio demo',
  version: '0.1.0',
  summary: 'A plugin created in the Studio.',
  category: 'reference',
  tags: ['demo'],
  icon: 'plugin',
  license: 'MIT',
  manifest: { schemaVersion: 2, id: 'studio-demo' },
  widgetUi: { type: 'card', elements: [] },
  sample: { bindings: { value: 0 }, state: 'ok' },
  ...overrides,
})

/** The refusal code a call throws, or a marker that it did not throw. */
const refusal = (run: () => unknown): string => {
  try {
    run()
  } catch (error) {
    return error instanceof StudioStoreError ? error.code : `unexpected: ${String(error)}`
  }
  return 'no error'
}

const validation = { ok: true, failures: [] }

describe('Studio plugin store', () => {
  it('starts empty', () => {
    const { store } = freshStore()
    expect(store.list()).toEqual([])
    expect(store.get('studio-demo')).toBeNull()
  })

  it('creates a plugin at revision 1 with the injected clock', () => {
    const { store } = freshStore({ now: () => 1000 })

    const created = store.create(draft())

    expect(created).toEqual({ ...draft(), revision: 1, createdAt: 1000, updatedAt: 1000 })
    expect(store.get('studio-demo')).toEqual(created)
    expect(store.list()).toEqual([created])
  })

  it('lists plugins by id regardless of insertion order', () => {
    const { store } = freshStore()
    store.create(draft({ id: 'zebra' }))
    store.create(draft({ id: 'alpha' }))

    expect(store.list().map((plugin) => plugin.id)).toEqual(['alpha', 'zebra'])
  })

  it('refuses a duplicate id', () => {
    const { store } = freshStore()
    store.create(draft())

    expect(refusal(() => store.create(draft({ name: 'Another name' })))).toBe('STUDIO_DUPLICATE_ID')
    expect(store.list()).toHaveLength(1)
    expect(store.get('studio-demo')?.name).toBe('Studio demo')
  })

  it('updates a plugin, bumping the revision and keeping createdAt', () => {
    let clock = 1000
    const { store } = freshStore({ now: () => clock })
    store.create(draft())
    clock = 2000

    const updated = store.update(draft({ name: 'Renamed' }), 1)

    expect(updated).toMatchObject({
      id: 'studio-demo',
      name: 'Renamed',
      revision: 2,
      createdAt: 1000,
      updatedAt: 2000,
    })
    expect(store.get('studio-demo')).toEqual(updated)
  })

  it('refuses an update of a missing record', () => {
    const { store } = freshStore()
    expect(refusal(() => store.update(draft(), 1))).toBe('STUDIO_NOT_FOUND')
  })

  it('refuses a stale revision and leaves the record untouched', () => {
    const { store } = freshStore()
    store.create(draft())
    store.update(draft({ name: 'Second' }), 1)

    expect(refusal(() => store.update(draft({ name: 'Stale' }), 1))).toBe(
      'STUDIO_REVISION_CONFLICT',
    )
    expect(store.get('studio-demo')?.name).toBe('Second')
  })

  it('deletes a plugin at its current revision', () => {
    const { store } = freshStore()
    store.create(draft())

    store.remove('studio-demo', 1)

    expect(store.get('studio-demo')).toBeNull()
    expect(store.list()).toEqual([])
  })

  it('refuses a delete at a stale revision or of a missing record', () => {
    const { store } = freshStore()
    store.create(draft())

    expect(refusal(() => store.remove('studio-demo', 9))).toBe('STUDIO_REVISION_CONFLICT')
    expect(store.get('studio-demo')).not.toBeNull()
    expect(refusal(() => store.remove('ghost', 1))).toBe('STUDIO_NOT_FOUND')
  })

  it('survives a relaunch: a new store instance in the same folder sees every write', () => {
    const { store, directory } = freshStore({ now: () => 1000 })
    store.create(draft())
    store.update(draft({ summary: 'Edited before the relaunch' }), 1)

    const reopened = createStudioStore(directory)

    expect(reopened.get('studio-demo')).toMatchObject({
      summary: 'Edited before the relaunch',
      revision: 2,
    })
    reopened.create(draft({ id: 'second' }))
    expect(store.list().map((plugin) => plugin.id)).toEqual(['second', 'studio-demo'])
  })

  it('never resolves a prototype key as a record', () => {
    const { store } = freshStore()

    expect(store.get('__proto__')).toBeNull()
    expect(store.getPublication('__proto__')).toBeNull()
    expect(refusal(() => store.remove('constructor', 1))).toBe('STUDIO_NOT_FOUND')
    expect(refusal(() => store.decidePublication('__proto__', 1, { decision: 'approve' }))).toBe(
      'STUDIO_NOT_FOUND',
    )
  })

  it('keeps unicode text and timestamps beyond 2^53 exact', () => {
    const huge = Number.MAX_SAFE_INTEGER
    const { store, directory } = freshStore({ now: () => huge })

    store.create(draft({ name: 'Café ☕ – plugin', summary: 'Ça marche' }))

    const reopened = createStudioStore(directory).get('studio-demo')
    expect(reopened?.name).toBe('Café ☕ – plugin')
    expect(reopened?.createdAt).toBe(huge)
    expect(reopened?.updatedAt).toBe(huge)
  })

  it('writes one document atomically and leaves no temporary file behind', () => {
    const { store, directory } = freshStore()
    store.create(draft())
    store.update(draft({ name: 'Again' }), 1)

    expect(readdirSync(directory)).toEqual([STUDIO_STORE_FILE_NAME])
    const document = JSON.parse(readFileSync(join(directory, STUDIO_STORE_FILE_NAME), 'utf8'))
    expect(document.version).toBe(1)
    expect(document.plugins['studio-demo'].revision).toBe(2)
  })

  it('reports an unreadable document instead of replacing it', () => {
    const { directory } = freshStore()
    const path = join(directory, STUDIO_STORE_FILE_NAME)
    writeFileSync(path, '{ not json', 'utf8')
    const store = createStudioStore(directory)

    expect(refusal(() => store.list())).toBe('STUDIO_UNAVAILABLE')
    expect(refusal(() => store.create(draft()))).toBe('STUDIO_UNAVAILABLE')
    expect(readFileSync(path, 'utf8')).toBe('{ not json')
  })

  it('reports a document from a newer version instead of guessing', () => {
    const { directory } = freshStore()
    writeFileSync(
      join(directory, STUDIO_STORE_FILE_NAME),
      JSON.stringify({ version: 99, plugins: {}, publications: {} }),
      'utf8',
    )

    expect(refusal(() => createStudioStore(directory).list())).toBe('STUDIO_UNAVAILABLE')
  })
})

describe('Studio publication store', () => {
  it('publishes a frozen snapshot of the plugin revision', () => {
    const { store } = freshStore({ now: () => 1000, newPendingId: () => 'pub-fixed' })
    store.create(draft())

    const publication = store.publish({
      id: 'studio-demo',
      revision: 1,
      changelog: 'First release',
      validation,
      licenseGrant: true,
    })

    expect(publication).toMatchObject({
      pendingId: 'pub-fixed',
      status: 'pending-review',
      changelog: 'First release',
      validation,
      licenseGrant: true,
      revision: 1,
      createdAt: 1000,
      decidedAt: null,
      decisionReason: null,
    })
    expect(publication.submission.revision).toBe(1)

    store.update(draft({ name: 'Edited after publishing' }), 1)

    expect(store.getPublication('pub-fixed')?.submission.name).toBe('Studio demo')
  })

  it('refuses to publish a missing plugin or a stale revision', () => {
    const { store } = freshStore()
    expect(
      refusal(() =>
        store.publish({ id: 'ghost', revision: 1, changelog: 'x', validation, licenseGrant: true }),
      ),
    ).toBe('STUDIO_NOT_FOUND')
    expect(store.listPublications()).toEqual([])

    store.create(draft())
    expect(
      refusal(() =>
        store.publish({
          id: 'studio-demo',
          revision: 2,
          changelog: 'x',
          validation,
          licenseGrant: true,
        }),
      ),
    ).toBe('STUDIO_REVISION_CONFLICT')
    expect(store.listPublications()).toEqual([])
  })

  it('refuses a duplicate pending id', () => {
    const { store } = freshStore({ newPendingId: () => 'pub-fixed' })
    store.create(draft())
    store.publish({
      id: 'studio-demo',
      revision: 1,
      changelog: 'One',
      validation,
      licenseGrant: true,
    })

    expect(
      refusal(() =>
        store.publish({
          id: 'studio-demo',
          revision: 1,
          changelog: 'Two',
          validation,
          licenseGrant: true,
        }),
      ),
    ).toBe('STUDIO_DUPLICATE_ID')
    expect(store.listPublications().map((publication) => publication.changelog)).toEqual(['One'])
  })

  it('refuses to queue a plugin that failed validation and writes nothing', () => {
    const { store } = freshStore()
    store.create(draft())

    expect(
      refusal(() =>
        store.publish({
          id: 'studio-demo',
          revision: 1,
          changelog: 'One',
          validation: { ok: false, failures: [{ code: 'manifest:id', message: 'Missing id.' }] },
          licenseGrant: true,
        }),
      ),
    ).toBe('STUDIO_VALIDATION_FAILED')
    expect(store.listPublications()).toEqual([])
  })

  it('reports a failed write as unavailable and keeps the committed document', () => {
    const { store, directory } = freshStore()
    store.create(draft())
    // A directory where the temporary file goes makes the write itself fail,
    // after the document was read successfully.
    mkdirSync(join(directory, `${STUDIO_STORE_FILE_NAME}.${process.pid}.tmp`))

    expect(refusal(() => store.create(draft({ id: 'second' })))).toBe('STUDIO_UNAVAILABLE')
    expect(store.list().map((plugin) => plugin.id)).toEqual(['studio-demo'])
  })

  it('lists publications newest first and reads one by id', () => {
    let clock = 1000
    const { store } = freshStore({ now: () => clock })
    store.create(draft())
    store.publish({
      id: 'studio-demo',
      revision: 1,
      changelog: 'Older',
      validation,
      licenseGrant: true,
    })
    const older = store.listPublications()[0]
    clock = 2000
    store.publish({
      id: 'studio-demo',
      revision: 1,
      changelog: 'Newer',
      validation,
      licenseGrant: true,
    })

    const listed = store.listPublications()
    expect(listed.map((publication) => publication.changelog)).toEqual(['Newer', 'Older'])
    expect(store.getPublication(older?.pendingId ?? '')).toEqual(older)
    expect(store.getPublication('missing')).toBeNull()
  })

  it('approves a publication and bumps its revision', () => {
    const { store } = freshStore({ now: () => 1000 })
    store.create(draft())
    const published = store.publish({
      id: 'studio-demo',
      revision: 1,
      changelog: 'One',
      validation,
      licenseGrant: true,
    })

    const decided = store.decidePublication(published.pendingId, 1, { decision: 'approve' })

    expect(decided).toMatchObject({
      status: 'approved',
      revision: 2,
      decidedAt: 1000,
      decisionReason: null,
    })
  })

  it('rejects a publication with its reason', () => {
    const { store } = freshStore()
    store.create(draft())
    const published = store.publish({
      id: 'studio-demo',
      revision: 1,
      changelog: 'One',
      validation,
      licenseGrant: true,
    })

    const decided = store.decidePublication(published.pendingId, 1, {
      decision: 'reject',
      reason: 'The sample does not match the widget.',
    })

    expect(decided.status).toBe('rejected')
    expect(decided.decisionReason).toBe('The sample does not match the widget.')
  })

  it('refuses a stale, repeated or missing decision', () => {
    const { store } = freshStore()
    store.create(draft())
    const published = store.publish({
      id: 'studio-demo',
      revision: 1,
      changelog: 'One',
      validation,
      licenseGrant: true,
    })

    expect(
      refusal(() => store.decidePublication(published.pendingId, 9, { decision: 'approve' })),
    ).toBe('STUDIO_REVISION_CONFLICT')
    expect(store.getPublication(published.pendingId)).toMatchObject({
      status: 'pending-review',
      revision: 1,
    })
    store.decidePublication(published.pendingId, 1, { decision: 'approve' })
    expect(
      refusal(() => store.decidePublication(published.pendingId, 2, { decision: 'approve' })),
    ).toBe('STUDIO_REVISION_CONFLICT')
    expect(store.getPublication(published.pendingId)).toMatchObject({
      status: 'approved',
      revision: 2,
    })
    expect(refusal(() => store.decidePublication('ghost', 1, { decision: 'approve' }))).toBe(
      'STUDIO_NOT_FOUND',
    )
  })
})
