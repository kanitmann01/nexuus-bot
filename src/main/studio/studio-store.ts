import { randomUUID } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  type StudioPlugin,
  type StudioPluginDraft,
  type StudioPublication,
  type StudioValidation,
  studioPluginSchema,
  studioPublicationSchema,
} from '../../shared/studio'

/**
 * Studio's two stores - the authored plugins and the publication queue - kept
 * as one JSON document on disk. The Python app keeps the same records as JSON
 * files, so this needs no database migration and the file survives a relaunch.
 *
 * Every write replaces the whole document atomically: the new file is flushed
 * and then renamed over the old one, so a reader sees the previous document or
 * the new one, never a half-written file. Each operation re-reads from disk, so
 * a second store instance in the same folder always sees the last committed
 * state.
 */

export const STUDIO_STORE_FILE_NAME = 'studio.json'

const STUDIO_DOCUMENT_VERSION = 1

const studioDocumentSchema = z.strictObject({
  version: z.literal(STUDIO_DOCUMENT_VERSION),
  plugins: z.record(z.string(), studioPluginSchema),
  publications: z.record(z.string(), studioPublicationSchema),
})

type StudioDocument = z.infer<typeof studioDocumentSchema>

const emptyDocument = (): StudioDocument => ({
  version: STUDIO_DOCUMENT_VERSION,
  plugins: {},
  publications: {},
})

/** The refusals Studio reports; the IPC layer passes the code through unchanged. */
export type StudioStoreErrorCode =
  | 'STUDIO_NOT_FOUND'
  | 'STUDIO_DUPLICATE_ID'
  | 'STUDIO_REVISION_CONFLICT'
  | 'STUDIO_VALIDATION_FAILED'
  | 'STUDIO_UNAVAILABLE'

export class StudioStoreError extends Error {
  readonly code: StudioStoreErrorCode

  constructor(code: StudioStoreErrorCode, message: string) {
    super(message)
    this.name = 'StudioStoreError'
    this.code = code
  }
}

/** A publication decision; a rejection carries the reason the reviewer wrote. */
export type StudioDecision =
  | { readonly decision: 'approve' }
  | { readonly decision: 'reject'; readonly reason: string }

export interface StudioPublishInput {
  readonly id: string
  readonly revision: number
  readonly changelog: string
  readonly validation: StudioValidation
  /** The author's distribution grant; the request schema only admits true. */
  readonly licenseGrant: true
}

export interface StudioStore {
  list(): StudioPlugin[]
  get(id: string): StudioPlugin | null
  create(draft: StudioPluginDraft): StudioPlugin
  update(draft: StudioPluginDraft, revision: number): StudioPlugin
  remove(id: string, revision: number): void
  listPublications(): StudioPublication[]
  getPublication(pendingId: string): StudioPublication | null
  publish(input: StudioPublishInput): StudioPublication
  decidePublication(
    pendingId: string,
    revision: number,
    decision: StudioDecision,
  ): StudioPublication
}

export interface StudioStoreOptions {
  /** The clock, injected so tests are deterministic. */
  readonly now?: (() => number) | undefined
  /** The pending id generator, injected so tests are deterministic. */
  readonly newPendingId?: (() => string) | undefined
}

const isMissingFile = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT'

/** Own entries only, so a lookup can never resolve `__proto__` to the prototype. */
const recordAt = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined

const notFound = (id: string) =>
  new StudioStoreError('STUDIO_NOT_FOUND', `No Studio plugin has the id "${id}".`)

const publicationNotFound = (pendingId: string) =>
  new StudioStoreError('STUDIO_NOT_FOUND', `No publication has the id "${pendingId}".`)

const revisionConflict = (id: string, given: number, current: number) =>
  new StudioStoreError(
    'STUDIO_REVISION_CONFLICT',
    `The record "${id}" is at revision ${current}, not ${given}; reload it before writing.`,
  )

/**
 * Opens (creating when needed) the Studio store in `directory`. The caller
 * keeps the handle; nothing here holds a file open between calls.
 */
export const createStudioStore = (
  directory: string,
  options: StudioStoreOptions = {},
): StudioStore => {
  const path = join(directory, STUDIO_STORE_FILE_NAME)
  const now = options.now ?? (() => Date.now())
  const newPendingId =
    options.newPendingId ?? (() => `pub-${randomUUID().replaceAll('-', '').slice(0, 12)}`)

  const read = (): StudioDocument => {
    let text: string
    try {
      text = readFileSync(path, 'utf8')
    } catch (error) {
      if (isMissingFile(error)) return emptyDocument()
      throw new StudioStoreError('STUDIO_UNAVAILABLE', 'The Studio store could not be read.')
    }
    try {
      return studioDocumentSchema.parse(JSON.parse(text))
    } catch {
      // A corrupt document is reported, never silently replaced: the user's
      // authored plugins are still in the file.
      throw new StudioStoreError('STUDIO_UNAVAILABLE', 'The Studio store is not readable.')
    }
  }

  const write = (document: StudioDocument): void => {
    const temporary = `${path}.${process.pid}.tmp`
    try {
      mkdirSync(directory, { recursive: true })
      writeFileSync(temporary, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
      // Flush the content before the rename publishes it, so a crash leaves the
      // previous document or the complete new one, never a truncated file.
      const file = openSync(temporary, 'r+')
      try {
        fsyncSync(file)
      } finally {
        closeSync(file)
      }
      renameSync(temporary, path)
    } catch {
      // A full disk or a locked file must arrive as a typed refusal, and a
      // half-written temporary file must not stay behind.
      try {
        unlinkSync(temporary)
      } catch {
        // Nothing was written yet, so there is nothing to remove.
      }
      throw new StudioStoreError('STUDIO_UNAVAILABLE', 'The Studio store could not be written.')
    }
    // Windows cannot open a directory handle; NTFS journals the rename there.
    // A failure here loses durability, not the document, so it is best effort.
    if (process.platform !== 'win32') {
      try {
        const folder = openSync(directory, 'r')
        try {
          fsyncSync(folder)
        } finally {
          closeSync(folder)
        }
      } catch {
        // The rename already committed the document; only the entry is unflushed.
      }
    }
  }

  const list = (): StudioPlugin[] =>
    Object.values(read().plugins).sort((a, b) => a.id.localeCompare(b.id))

  const get = (id: string): StudioPlugin | null => recordAt(read().plugins, id) ?? null

  const create = (draft: StudioPluginDraft): StudioPlugin => {
    const document = read()
    if (recordAt(document.plugins, draft.id) !== undefined) {
      throw new StudioStoreError(
        'STUDIO_DUPLICATE_ID',
        `A Studio plugin with the id "${draft.id}" already exists.`,
      )
    }
    const at = now()
    const plugin = studioPluginSchema.parse({
      ...draft,
      revision: 1,
      createdAt: at,
      updatedAt: at,
    })
    write({ ...document, plugins: { ...document.plugins, [plugin.id]: plugin } })
    return plugin
  }

  const update = (draft: StudioPluginDraft, revision: number): StudioPlugin => {
    const document = read()
    const existing = recordAt(document.plugins, draft.id)
    if (existing === undefined) throw notFound(draft.id)
    if (existing.revision !== revision) {
      throw revisionConflict(existing.id, revision, existing.revision)
    }
    const plugin = studioPluginSchema.parse({
      ...draft,
      revision: existing.revision + 1,
      createdAt: existing.createdAt,
      updatedAt: now(),
    })
    write({ ...document, plugins: { ...document.plugins, [plugin.id]: plugin } })
    return plugin
  }

  const remove = (id: string, revision: number): void => {
    const document = read()
    const existing = recordAt(document.plugins, id)
    if (existing === undefined) throw notFound(id)
    if (existing.revision !== revision) throw revisionConflict(id, revision, existing.revision)
    const plugins = { ...document.plugins }
    delete plugins[id]
    write({ ...document, plugins })
  }

  const listPublications = (): StudioPublication[] =>
    Object.values(read().publications).sort(
      (a, b) => b.createdAt - a.createdAt || a.pendingId.localeCompare(b.pendingId),
    )

  const getPublication = (pendingId: string): StudioPublication | null =>
    recordAt(read().publications, pendingId) ?? null

  const publish = (input: StudioPublishInput): StudioPublication => {
    const document = read()
    const plugin = recordAt(document.plugins, input.id)
    if (plugin === undefined) throw notFound(input.id)
    if (plugin.revision !== input.revision) {
      throw revisionConflict(plugin.id, input.revision, plugin.revision)
    }
    if (!input.validation.ok) {
      throw new StudioStoreError(
        'STUDIO_VALIDATION_FAILED',
        'The plugin did not pass validation, so it was not queued for review.',
      )
    }
    const pendingId = newPendingId()
    if (recordAt(document.publications, pendingId) !== undefined) {
      throw new StudioStoreError(
        'STUDIO_DUPLICATE_ID',
        `A publication with the id "${pendingId}" already exists.`,
      )
    }
    const publication = studioPublicationSchema.parse({
      pendingId,
      // The submission is frozen here: later edits to the draft cannot change
      // what a reviewer decided on.
      submission: plugin,
      status: 'pending-review',
      changelog: input.changelog,
      validation: input.validation,
      licenseGrant: input.licenseGrant,
      revision: 1,
      createdAt: now(),
      decidedAt: null,
      decisionReason: null,
    })
    write({
      ...document,
      publications: { ...document.publications, [publication.pendingId]: publication },
    })
    return publication
  }

  const decidePublication = (
    pendingId: string,
    revision: number,
    decision: StudioDecision,
  ): StudioPublication => {
    const document = read()
    const existing = recordAt(document.publications, pendingId)
    if (existing === undefined) throw publicationNotFound(pendingId)
    if (existing.status !== 'pending-review') {
      throw new StudioStoreError(
        'STUDIO_REVISION_CONFLICT',
        `The publication "${pendingId}" was already ${existing.status}.`,
      )
    }
    if (existing.revision !== revision) {
      throw revisionConflict(pendingId, revision, existing.revision)
    }
    const publication = studioPublicationSchema.parse({
      ...existing,
      status: decision.decision === 'approve' ? 'approved' : 'rejected',
      revision: existing.revision + 1,
      decidedAt: now(),
      decisionReason: decision.decision === 'reject' ? decision.reason : null,
    })
    write({
      ...document,
      publications: { ...document.publications, [publication.pendingId]: publication },
    })
    return publication
  }

  return {
    list,
    get,
    create,
    update,
    remove,
    listPublications,
    getPublication,
    publish,
    decidePublication,
  }
}
