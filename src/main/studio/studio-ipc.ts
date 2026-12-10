import type { IpcError, IpcErrorCode, IpcResult } from '../../shared/ipc-contract'
import {
  type StudioData,
  studioCreateRequestSchema,
  studioDeleteRequestSchema,
  studioIdRequestSchema,
  studioListRequestSchema,
  studioPublicationDecideRequestSchema,
  studioPublicationIdRequestSchema,
  studioPublicationListRequestSchema,
  studioPublishRequestSchema,
  studioUpdateRequestSchema,
} from '../../shared/studio'
import { isAllowedNavigationTarget, type NavigationTargets } from '../security'
import { type StudioStore, StudioStoreError } from './studio-store'

/** The Studio channels, each named by what it does to the two stores. */
export type StudioOperation =
  | 'list'
  | 'get'
  | 'create'
  | 'update'
  | 'delete'
  | 'publish'
  | 'publication-list'
  | 'publication-get'
  | 'publication-decide'

export interface StudioRequestInput {
  readonly senderUrl: string | null
  readonly payload: unknown
  readonly navigationTargets: NavigationTargets
  /** Null only when the app was wired without a Studio store; then every call says so. */
  readonly store: StudioStore | null
}

const failure = (code: IpcErrorCode, message: string): { ok: false; error: IpcError } => ({
  ok: false,
  error: { code, message },
})

const invalidPayload = () => failure('INVALID_PAYLOAD', 'The request payload is not valid.')

/**
 * Pure handler for every Studio channel: trust the sender, validate the payload,
 * then touch the store. Store refusals keep their own code so the renderer can
 * tell a missing record from a stale revision or a duplicate id.
 */
export const handleStudioRequest = (
  input: StudioRequestInput,
  operation: StudioOperation,
): IpcResult<StudioData> => {
  const { senderUrl, payload, navigationTargets, store } = input

  if (!senderUrl || !isAllowedNavigationTarget(senderUrl, navigationTargets)) {
    return failure('UNTRUSTED_SENDER', 'The request did not come from the app renderer.')
  }

  const run = <T>(work: (studio: StudioStore) => T): IpcResult<T> => {
    if (store === null) {
      return failure('STUDIO_UNAVAILABLE', 'The Studio store is unavailable.')
    }
    try {
      return { ok: true, data: work(store) }
    } catch (error) {
      if (error instanceof StudioStoreError) {
        return failure(error.code, error.message)
      }
      throw error
    }
  }

  switch (operation) {
    case 'list': {
      if (!studioListRequestSchema.safeParse(payload).success) return invalidPayload()
      return run((studio) => ({ plugins: studio.list() }))
    }
    case 'get': {
      const request = studioIdRequestSchema.safeParse(payload)
      if (!request.success) return invalidPayload()
      const { id } = request.data
      return run((studio) => {
        const plugin = studio.get(id)
        if (plugin === null) {
          throw new StudioStoreError('STUDIO_NOT_FOUND', `No Studio plugin has the id "${id}".`)
        }
        return { plugin }
      })
    }
    case 'create': {
      const request = studioCreateRequestSchema.safeParse(payload)
      if (!request.success) return invalidPayload()
      return run((studio) => ({ plugin: studio.create(request.data.draft) }))
    }
    case 'update': {
      const request = studioUpdateRequestSchema.safeParse(payload)
      if (!request.success) return invalidPayload()
      return run((studio) => ({
        plugin: studio.update(request.data.draft, request.data.revision),
      }))
    }
    case 'delete': {
      const request = studioDeleteRequestSchema.safeParse(payload)
      if (!request.success) return invalidPayload()
      const { id, revision } = request.data
      return run((studio) => {
        studio.remove(id, revision)
        return { id, deleted: true as const }
      })
    }
    case 'publish': {
      const request = studioPublishRequestSchema.safeParse(payload)
      if (!request.success) return invalidPayload()
      const { id, revision, changelog, validation, licenseGrant } = request.data
      return run((studio) => ({
        publication: studio.publish({ id, revision, changelog, validation, licenseGrant }),
      }))
    }
    case 'publication-list': {
      if (!studioPublicationListRequestSchema.safeParse(payload).success) return invalidPayload()
      return run((studio) => ({ publications: studio.listPublications() }))
    }
    case 'publication-get': {
      const request = studioPublicationIdRequestSchema.safeParse(payload)
      if (!request.success) return invalidPayload()
      const { pendingId } = request.data
      return run((studio) => {
        const publication = studio.getPublication(pendingId)
        if (publication === null) {
          throw new StudioStoreError(
            'STUDIO_NOT_FOUND',
            `No publication has the id "${pendingId}".`,
          )
        }
        return { publication }
      })
    }
    case 'publication-decide': {
      const request = studioPublicationDecideRequestSchema.safeParse(payload)
      if (!request.success) return invalidPayload()
      const { pendingId, revision, decision } = request.data
      return run((studio) => ({
        publication: studio.decidePublication(pendingId, revision, decision),
      }))
    }
  }
}
