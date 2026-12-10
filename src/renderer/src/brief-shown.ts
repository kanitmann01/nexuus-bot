import type { Brief } from '../../shared/brief'

/**
 * The work-item keys the opening brief already renders - exactly what it shows,
 * caps included. The digest omits these and keeps everything else, so a mail
 * thread or workbook row past the brief's three-item cap is still reachable.
 *
 * Keys match the combined view's own (`workbook:<kind>:<id>`, `mail:<id>`).
 */
export const briefShownEntries = (brief: Brief | null): string[] => {
  if (brief === null) return []
  const workbook =
    brief.workbook.status === 'ok'
      ? brief.workbook.highlights.map((highlight) => `workbook:${highlight.kind}:${highlight.id}`)
      : []
  return [...workbook, ...brief.inbox.items.map((item) => `mail:${item.id}`)]
}
