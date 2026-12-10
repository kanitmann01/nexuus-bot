/**
 * One in-process signal for "the plugin set changed".
 *
 * The marketplace and the desk's action list are sibling surfaces on the same
 * window, so enabling or installing a plugin in one has to refresh the other.
 * A module-level listener set keeps that out of both components' props, the
 * same way `inbox-refresh` keeps inbox updates out of the desk's.
 */
const listeners = new Set<() => void>()

/** Tell every mounted plugin surface to reload. */
export const notifyPluginsChanged = (): void => {
  for (const listener of listeners) listener()
}

/** Subscribe one reload; returns the unsubscribe function. */
export const subscribePluginsChanged = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
