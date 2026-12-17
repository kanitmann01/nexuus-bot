import type { IpcMain, WebContents } from 'electron'
import type { z } from 'zod'
import { IPC_CHANNELS, type IpcChannel } from '../../shared/ipc-channels'
import type { IpcResult } from '../../shared/ipc-contract'
import {
  discardSavedPresentationDraftSchema,
  getSavedPresentationDraftSchema,
  presentationBuildSchema,
  presentationDiscardSchema,
  presentationExportSchema,
  presentationLoadSchema,
  presentationReviewSchema,
  savePresentationDraftSchema,
} from '../../shared/presentation'
import { isAllowedNavigationTarget, type NavigationTargets } from '../security'
import type { PresentationDraftStore } from './presentation-draft-store'
import type { PresentationService } from './presentation-service'

/**
 * A reload can reuse the WebContents id. Invalidate at both ends of a
 * navigation so the outgoing document cannot leave a newly issued grant.
 * Navigation within the same document or slide iframe is not a new owner.
 */
export const bindPresentationOwner = (owner: WebContents, close: (id: number) => void): void => {
  const id = owner.id
  const invalidate = () => close(id)
  owner.on('did-start-navigation', (event) => {
    if (event.isMainFrame && !event.isSameDocument) invalidate()
  })
  owner.on('did-navigate', invalidate)
  owner.on('render-process-gone', invalidate)
  owner.once('destroyed', invalidate)
}

/**
 * The live Desk's top-level frame only. Do not let the print/preview document,
 * another window or a sender-supplied path/HTML reach this capability.
 */
export const registerPresentationIpc = ({
  ipcMain,
  navigationTargets,
  getOwner,
  service,
  drafts,
  isUnlocked,
}: {
  ipcMain: Pick<IpcMain, 'handle'>
  navigationTargets: NavigationTargets
  getOwner: () => WebContents | null
  service: PresentationService
  drafts: PresentationDraftStore
  isUnlocked?: () => boolean
}): void => {
  const handle = <Request, Response>(
    channel: IpcChannel,
    schema: z.ZodType<Request>,
    action: (owner: number, request: Request) => IpcResult<Response> | Promise<IpcResult<Response>>,
  ) => {
    ipcMain.handle(channel, async (event, payload: unknown): Promise<IpcResult<Response>> => {
      const frame = event.senderFrame
      if (
        event.sender !== getOwner() ||
        event.sender.isDestroyed() ||
        !frame ||
        frame !== event.sender.mainFrame ||
        !isAllowedNavigationTarget(frame.url, navigationTargets)
      ) {
        return {
          ok: false,
          error: { code: 'UNTRUSTED_SENDER', message: 'Open this tool from the Desk window.' },
        }
      }
      if (isUnlocked && !isUnlocked()) {
        return {
          ok: false,
          error: {
            code: 'LOCKED',
            message: 'The app is locked. Unlock your local profile to continue.',
          },
        }
      }
      const parsed = schema.safeParse(payload)
      if (!parsed.success)
        return {
          ok: false,
          error: { code: 'INVALID_PAYLOAD', message: 'The presentation request is not valid.' },
        }
      try {
        return await action(event.sender.id, parsed.data)
      } catch {
        return {
          ok: false,
          error: { code: 'INTERNAL', message: 'The presentation tool is unavailable. Try again.' },
        }
      }
    })
  }
  handle(IPC_CHANNELS.presentationLoad, presentationLoadSchema, service.load)
  handle(IPC_CHANNELS.presentationBuild, presentationBuildSchema, service.build)
  handle(IPC_CHANNELS.presentationReview, presentationReviewSchema, service.review)
  handle(IPC_CHANNELS.presentationExport, presentationExportSchema, service.exportPdf)
  handle(IPC_CHANNELS.presentationDiscard, presentationDiscardSchema, service.discard)
  handle(IPC_CHANNELS.presentationDraftGet, getSavedPresentationDraftSchema, () => drafts.get())
  handle(IPC_CHANNELS.presentationDraftSave, savePresentationDraftSchema, (_owner, request) =>
    drafts.save(request),
  )
  handle(
    IPC_CHANNELS.presentationDraftDiscard,
    discardSavedPresentationDraftSchema,
    (_owner, request) => drafts.discard(request),
  )
}
