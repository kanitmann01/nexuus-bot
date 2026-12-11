import type { PluginCardElement } from '../../shared/plugins'

/**
 * One card element as plain text. Every branch reads only string-ish fields and
 * joins them, so a malformed element renders something readable instead of
 * throwing, and nothing here can produce markup: callers render the result as a
 * text node.
 */
export const elementText = (element: PluginCardElement): string => {
  const record = element as Record<string, unknown>
  const label = String(record.label ?? '')
  switch (element.kind) {
    case 'text':
      return String(record.text ?? '')
    case 'metric':
    case 'delta':
      return `${label}${label ? ': ' : ''}${String(record.value ?? '')}`
    case 'status':
      return String(record.text ?? '')
    case 'progress':
      return `${label}${label ? ': ' : ''}${String(record.value ?? '')}/${String(record.target ?? '')}`
    default: {
      const rows = Array.isArray(record.rows)
        ? record.rows
        : Array.isArray(record.items)
          ? record.items
          : []
      return rows
        .map((row) =>
          row !== null && typeof row === 'object'
            ? Object.values(row as Record<string, unknown>)
                .filter((value) => typeof value === 'string' && value)
                .join(' · ')
            : String(row),
        )
        .join(' | ')
    }
  }
}
