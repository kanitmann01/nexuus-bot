/**
 * One in-process signal for "readiness may have changed".
 *
 * Saving an AI setting or key, or a mail change, can flip the header pill, and
 * those happen in sibling surfaces on the same window. A module-level listener
 * set keeps it out of their props, the same way `inbox-refresh` keeps inbox
 * updates out of the desk's. It is an event, never a polling loop.
 */
const listeners = new Set<() => void>()

/** Tells every mounted readiness surface to re-read. */
export const notifyReadinessChanged = (): void => {
  for (const listener of [...listeners]) listener()
}

export const subscribeReadinessChanged = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
