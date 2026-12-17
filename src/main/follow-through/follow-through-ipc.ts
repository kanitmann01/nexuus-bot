import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import { followThroughRequest } from '../../shared/follow-through'
import { IPC_CHANNELS } from '../../shared/ipc-channels'
import { isAllowedNavigationTarget, type NavigationTargets } from '../security'
import type { FollowThroughService } from './follow-through-service'

const blocked = (code: 'LOCKED' | 'UNTRUSTED_SENDER' | 'INVALID_PAYLOAD') => ({
  ok: false as const,
  error: {
    code,
    message:
      code === 'LOCKED'
        ? 'Unlock your local profile to open Follow-through.'
        : code === 'UNTRUSTED_SENDER'
          ? 'Open Follow-through in your Desk.'
          : 'This follow-through request is not valid.',
  },
})

export const registerFollowThrough = ({
  ipcMain,
  getOwner,
  navigationTargets,
  service,
  isUnlocked,
}: {
  ipcMain: Pick<IpcMain, 'handle'>
  getOwner: () => WebContents | null
  navigationTargets: NavigationTargets
  service: FollowThroughService
  isUnlocked: () => boolean
}): void => {
  const authorize = (event: IpcMainInvokeEvent) => {
    const sender = event.sender
    const frame = event.senderFrame
    return (): 'UNTRUSTED_SENDER' | 'LOCKED' | null => {
      if (
        sender !== getOwner() ||
        sender.isDestroyed() ||
        !frame ||
        frame !== sender.mainFrame ||
        !isAllowedNavigationTarget(frame.url, navigationTargets)
      )
        return 'UNTRUSTED_SENDER'
      return isUnlocked() ? null : 'LOCKED'
    }
  }
  ipcMain.handle(IPC_CHANNELS.followThrough, (event, input: unknown) => {
    const current = authorize(event)
    const denial = current()
    if (denial) return blocked(denial)
    const parsed = followThroughRequest.safeParse(input)
    if (!parsed.success) return blocked('INVALID_PAYLOAD')
    return service.run(parsed.data, current)
  })
  ipcMain.handle(IPC_CHANNELS.followThroughEntry, (event, input: unknown) => {
    const denial = authorize(event)()
    if (denial) return blocked(denial)
    if (input !== undefined) return blocked('INVALID_PAYLOAD')
    return service.entry()
  })
}
