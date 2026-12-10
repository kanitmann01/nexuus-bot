/**
 * Channel names shared by every process. Kept free of zod so the sandboxed
 * preload can import them without pulling a Node dependency into its bundle.
 */
export const IPC_CHANNELS = {
  appGetVersion: 'app:get-version',
  inboxList: 'inbox:list',
  ledgerList: 'ledger:list',
  dataSourceGet: 'data-source:get',
  dataSourceSet: 'data-source:set',
  dataSourcePick: 'data-source:pick',
  secretSet: 'secret:set',
  secretGet: 'secret:get',
  secretHas: 'secret:has',
  secretDelete: 'secret:delete',
  modelChat: 'model:chat',
  askStart: 'ask:start',
  askCancel: 'ask:cancel',
  askEvent: 'ask:event',
  actionProposed: 'action:proposed',
  actionApprove: 'action:approve',
  actionDismiss: 'action:dismiss',
  workbookDelta: 'workbook:delta',
  briefGet: 'brief:get',
  briefNarrative: 'brief:narrative',
  updateState: 'update:state',
  updateCheck: 'update:check',
  updateDownload: 'update:download',
  updateInstall: 'update:install',
  updateGetChannel: 'update:get-channel',
  updateSetChannel: 'update:set-channel',
  updateGetFeed: 'update:get-feed',
  updateRollback: 'update:rollback',
  memoryList: 'memory:list',
  memoryCorrect: 'memory:correct',
  memoryForget: 'memory:forget',
  workViewGet: 'work-view:get',
  digestGet: 'digest:get',
  commitmentAdd: 'commitment:add',
  commitmentComplete: 'commitment:complete',
  commitmentDismiss: 'commitment:dismiss',
} as const

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS]
