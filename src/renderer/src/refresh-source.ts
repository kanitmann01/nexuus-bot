import type { SourceId } from '../../shared/sources'

/**
 * Refresh the watcher immediately after a successful source change. A
 * transient poll failure does not undo a saved choice or leave an unhandled
 * rejection; the watcher has its own status row and regular retry cadence.
 */
export const refreshSource = async (source: SourceId): Promise<void> => {
  try {
    await window.desk.readSourceNow?.({ source })
  } catch {
    // Settings already succeeded. The next interval will retry this read.
  }
}
