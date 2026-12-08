/**
 * Channel names shared by every process. Kept free of zod so the sandboxed
 * preload can import them without pulling a Node dependency into its bundle.
 */
export const IPC_CHANNELS = {
  appGetVersion: 'app:get-version',
} as const

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS]
