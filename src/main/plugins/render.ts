import type { PluginCardElement } from '../../shared/plugins'

/**
 * Pure host-side rendering of ui-schema elements, ported from the Python
 * oracle (`nexuusbot/plugins/render.py`).
 *
 * No plugin code runs here: a schema document plus an already-computed binding
 * map becomes the element DTOs the dashboard draws. A missing binding renders a
 * blank element naming the binding, never an invented zero.
 */

export class PluginRenderError extends Error {
  readonly code = 'plugin:unknown-element'

  constructor(message: string) {
    super(message)
    this.name = 'PluginRenderError'
  }
}

const ELEMENT_KINDS = new Set([
  'metric',
  'text',
  'delta',
  'progress',
  'list',
  'table',
  'sparkline',
  'status',
  'timeline',
  'checklist',
])
const DIRECTIONS = new Set(['up', 'down', 'flat'])
const TONES = new Set(['ok', 'warn', 'attention', 'muted'])

type Bindings = Record<string, unknown>
type Schema = Record<string, unknown>
type Element = Record<string, unknown>

const string = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'object') return ''
  return String(value)
}

const number = (value: unknown): number | null => {
  if (typeof value === 'boolean' || value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text) return null
    const parsed = Number(text)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

const direction = (value: unknown): string => {
  const text = string(value).toLowerCase()
  return DIRECTIONS.has(text) ? text : 'flat'
}

const tone = (value: unknown): string => {
  const text = string(value).toLowerCase()
  return TONES.has(text) ? text : 'ok'
}

const boolean = (value: unknown): boolean => {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string')
    return ['1', 'true', 'yes', 'done', 'on'].includes(value.trim().toLowerCase())
  if (typeof value === 'number') return value !== 0
  return false
}

const bindingName = (element: Element, key = 'binding'): string =>
  typeof element[key] === 'string' ? (element[key] as string) : ''

const lookup = (bindings: Bindings, name: string): { value: unknown; found: boolean } => {
  if (!name || !(name in bindings)) return { value: undefined, found: false }
  const value = bindings[name]
  return value === null || value === undefined
    ? { value: undefined, found: false }
    : { value, found: true }
}

const withOptional = (target: Element, element: Element, key: string): Element => {
  if (key in element) target[key] = string(element[key])
  return target
}

const renderers: Record<string, (element: Element, bindings: Bindings) => Element> = {
  metric: (element, bindings) => {
    const name = bindingName(element)
    const { value, found } = lookup(bindings, name)
    return {
      kind: 'metric',
      state: found ? 'ok' : 'blank',
      value: found ? string(value) : '',
      ...(found ? {} : { reason: `no value for binding ${name}` }),
      label: string(element.label),
    }
  },
  text: (element, bindings) => {
    if (!('binding' in element)) return { kind: 'text', state: 'ok', text: string(element.text) }
    const name = bindingName(element)
    const { value, found } = lookup(bindings, name)
    return {
      kind: 'text',
      state: found ? 'ok' : 'blank',
      text: found ? string(value) : '',
      ...(found ? {} : { reason: `no value for binding ${name}` }),
    }
  },
  delta: (element, bindings) => {
    const name = bindingName(element)
    const { value, found } = lookup(bindings, name)
    const directionBinding = bindingName(element, 'directionBinding')
    const read = lookup(bindings, directionBinding)
    return {
      kind: 'delta',
      state: found ? 'ok' : 'blank',
      value: found ? string(value) : '',
      ...(found ? {} : { reason: `no value for binding ${name}` }),
      label: string(element.label),
      direction: read.found ? direction(read.value) : 'flat',
      window: string(element.window),
    }
  },
  progress: (element, bindings) => {
    const name = bindingName(element)
    const raw = lookup(bindings, name)
    const value = raw.found ? number(raw.value) : null
    const targetName = 'targetBinding' in element ? bindingName(element, 'targetBinding') : ''
    const rawTarget =
      'targetBinding' in element
        ? lookup(bindings, targetName)
        : { value: element.target, found: true }
    const target = rawTarget.found ? number(rawTarget.value) : null
    const toneBinding = bindingName(element, 'toneBinding')
    const readTone = lookup(bindings, toneBinding)
    return {
      kind: 'progress',
      state: value === null ? 'blank' : target === null ? 'blank' : 'ok',
      value,
      target,
      ...(value === null
        ? { reason: `no value for binding ${name}` }
        : target === null
          ? {
              reason:
                'targetBinding' in element
                  ? `no value for binding ${targetName}`
                  : 'no target for progress element',
            }
          : {}),
      label: string(element.label),
      unit: string(element.unit),
      tone: readTone.found ? tone(readTone.value) : tone(element.tone ?? 'ok'),
    }
  },
  list: (element, bindings) => {
    const name = bindingName(element, 'rowsBinding')
    const { value, found } = lookup(bindings, name)
    const dto: Element = withOptional({ kind: 'list' }, element, 'title')
    if (!found || !Array.isArray(value)) {
      return {
        ...dto,
        state: 'blank',
        rows: [],
        reason: found ? `rowsBinding ${name} must be a list` : `no value for binding ${name}`,
      }
    }
    const rows: Element[] = []
    for (const row of value) {
      if (typeof row === 'string') rows.push({ primary: row, secondary: '', meta: '' })
      else if (row !== null && typeof row === 'object' && !Array.isArray(row)) {
        const record = row as Element
        rows.push({
          primary: string(record.primary),
          secondary: string(record.secondary),
          meta: string(record.meta),
        })
      } else {
        return {
          ...dto,
          state: 'blank',
          rows: [],
          reason: `rowsBinding ${name} has a malformed row`,
        }
      }
    }
    return { ...dto, state: 'ok', rows }
  },
  table: (element, bindings) => {
    const name = bindingName(element, 'rowsBinding')
    const { value, found } = lookup(bindings, name)
    const dto: Element = withOptional({ kind: 'table' }, element, 'title')
    if (!Array.isArray(element.columns)) {
      return {
        ...dto,
        state: 'blank',
        columns: [],
        rows: [],
        reason: 'table columns must be a list',
      }
    }
    dto.columns = element.columns.map(string)
    if (!found || !Array.isArray(value)) {
      return {
        ...dto,
        state: 'blank',
        rows: [],
        reason: found ? `rowsBinding ${name} must be a list` : `no value for binding ${name}`,
      }
    }
    const rows: unknown[] = []
    for (const row of value) {
      if (Array.isArray(row)) rows.push(row.map(string))
      else if (row !== null && typeof row === 'object') {
        const record = row as Element
        rows.push([string(record.primary), string(record.secondary), string(record.meta)])
      } else {
        return {
          ...dto,
          state: 'blank',
          rows: [],
          reason: `rowsBinding ${name} has a malformed row`,
        }
      }
    }
    return { ...dto, state: 'ok', rows }
  },
  sparkline: (element, bindings) => {
    const name = bindingName(element, 'pointsBinding')
    const { value, found } = lookup(bindings, name)
    const dto: Element = withOptional({ kind: 'sparkline' }, element, 'label')
    if (!found || !Array.isArray(value) || value.length === 0) {
      return {
        ...dto,
        state: 'blank',
        points: [],
        min: null,
        max: null,
        reason: found
          ? `pointsBinding ${name} must be a nonempty list`
          : `no value for binding ${name}`,
      }
    }
    const points: number[] = []
    for (const point of value) {
      const parsed = number(point)
      if (parsed === null) {
        return {
          ...dto,
          state: 'blank',
          points: [],
          min: null,
          max: null,
          reason: `pointsBinding ${name} contains a non-numeric point`,
        }
      }
      points.push(parsed)
    }
    return { ...dto, state: 'ok', points, min: Math.min(...points), max: Math.max(...points) }
  },
  status: (element, bindings) => {
    const name = bindingName(element)
    const { value, found } = lookup(bindings, name)
    const toneBinding = bindingName(element, 'toneBinding')
    const readTone = lookup(bindings, toneBinding)
    return {
      kind: 'status',
      state: found ? 'ok' : 'blank',
      text: found ? string(value) : '',
      ...(found ? {} : { reason: `no value for binding ${name}` }),
      tone: readTone.found ? tone(readTone.value) : tone(element.tone ?? 'ok'),
    }
  },
  timeline: (element, bindings) => {
    const name = bindingName(element, 'itemsBinding')
    const { value, found } = lookup(bindings, name)
    const dto: Element = withOptional({ kind: 'timeline' }, element, 'title')
    if (!found || !Array.isArray(value)) {
      return {
        ...dto,
        state: 'blank',
        items: [],
        reason: found ? `itemsBinding ${name} must be a list` : `no value for binding ${name}`,
      }
    }
    const items: Element[] = []
    for (const item of value) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        return {
          ...dto,
          state: 'blank',
          items: [],
          reason: `itemsBinding ${name} has a malformed item`,
        }
      }
      const record = item as Element
      items.push({
        time: string(record.time),
        title: string(record.title),
        meta: string(record.meta),
      })
    }
    return { ...dto, state: 'ok', items }
  },
  checklist: (element, bindings) => {
    const name = bindingName(element, 'itemsBinding')
    const { value, found } = lookup(bindings, name)
    const dto: Element = withOptional({ kind: 'checklist' }, element, 'title')
    if (!found || !Array.isArray(value)) {
      return {
        ...dto,
        state: 'blank',
        items: [],
        reason: found ? `itemsBinding ${name} must be a list` : `no value for binding ${name}`,
      }
    }
    const items: Element[] = []
    for (const item of value) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        return {
          ...dto,
          state: 'blank',
          items: [],
          reason: `itemsBinding ${name} has a malformed item`,
        }
      }
      const record = item as Element
      items.push({ text: string(record.text), done: boolean(record.done), due: string(record.due) })
    }
    return { ...dto, state: 'ok', items }
  },
}

const blank = (kind: string, element: Element, reason: string): Element => {
  const dto: Element = { kind, state: 'blank', reason }
  if (kind === 'metric') return { ...dto, label: string(element.label), value: '' }
  if (kind === 'text') return { ...dto, text: '' }
  if (kind === 'delta')
    return {
      ...dto,
      label: string(element.label),
      value: '',
      direction: 'flat',
      window: string(element.window),
    }
  if (kind === 'progress')
    return {
      ...dto,
      label: string(element.label),
      value: null,
      target: null,
      unit: string(element.unit),
      tone: 'ok',
    }
  if (kind === 'list') return withOptional({ ...dto, rows: [] }, element, 'title')
  if (kind === 'table')
    return withOptional(
      {
        ...dto,
        rows: [],
        columns: Array.isArray(element.columns) ? element.columns.map(string) : [],
      },
      element,
      'title',
    )
  if (kind === 'sparkline')
    return withOptional({ ...dto, points: [], min: null, max: null }, element, 'label')
  if (kind === 'status') return { ...dto, text: '', tone: 'ok' }
  if (kind === 'timeline') return withOptional({ ...dto, items: [] }, element, 'title')
  return withOptional({ ...dto, items: [] }, element, 'title')
}

/** Render every element in a ui-schema; skip non-object entries. */
export const renderElements = (schema: unknown, bindings: Bindings): PluginCardElement[] => {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) return []
  const elements = (schema as Schema).elements
  if (!Array.isArray(elements)) return []
  const rendered: PluginCardElement[] = []
  for (const element of elements) {
    if (element === null || typeof element !== 'object' || Array.isArray(element)) continue
    const entry = element as Element
    const kind = entry.type
    if (typeof kind !== 'string' || !ELEMENT_KINDS.has(kind)) {
      throw new PluginRenderError(`unknown element kind: ${String(kind)}`)
    }
    const render = renderers[kind] as (element: Element, bindings: Bindings) => Element
    try {
      rendered.push(render(entry, bindings) as PluginCardElement)
    } catch {
      rendered.push(blank(kind, entry, `malformed ${kind} element`) as PluginCardElement)
    }
  }
  return rendered
}
