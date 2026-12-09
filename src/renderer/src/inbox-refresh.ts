const listeners = new Set<() => void>()

/** Tell every mounted Inbox to refetch after a committed change. */
export const notifyInboxChanged = (): void => {
  for (const listener of [...listeners]) listener()
}

/** Subscribe to inbox changes; the returned function removes this listener. */
export const subscribeInboxChanged = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
