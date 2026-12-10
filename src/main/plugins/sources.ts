import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parse as parseCsv } from 'csv-parse/sync'

/**
 * The declarative plugin data sources this runner executes, ported from the
 * Python oracle (`nexuusbot/plugins/sources.py`).
 *
 * Every reader is a pure function of its inputs plus the files it is allowed to
 * read, and never throws: a broken source is a blank state with a reason. A
 * blank never binds a zero, so the render layer shows nothing rather than an
 * invented number.
 */

export const SOURCE_STATES = ['ok', 'stale', 'blank', 'coarse', 'partial'] as const
export type SourceState = (typeof SOURCE_STATES)[number]

export interface SourceContext {
  readonly workspaceDir: string
  readonly dataDir: string
  /** Epoch milliseconds; injected so a test can hold time still. */
  readonly now: number
  readonly readGlobs: readonly string[]
}

export interface SourceResult {
  readonly state: SourceState
  readonly reason: string
  readonly human: string
  readonly asOf: string
  readonly source: string
  readonly bindings: Readonly<Record<string, unknown>>
  readonly files: readonly string[]
  readonly detail: Readonly<Record<string, unknown>>
}

const DEFAULT_WINDOW_MS = 86_400_000
const WORKSPACE_VAR = ['$', '{workspace}'].join('')
const PLUGIN_DATA_VAR = ['$', '{pluginData}'].join('')

const result = (
  state: SourceState,
  reason = '',
  human = '',
  asOf = '',
  source = '',
  bindings: Record<string, unknown> = {},
  files: readonly string[] = [],
  detail: Record<string, unknown> = {},
): SourceResult => ({ state, reason, human, asOf, source, bindings, files, detail })

const blank = (
  reason: string,
  human: string,
  source = '',
  files: readonly string[] = [],
  detail: Record<string, unknown> = {},
): SourceResult => result('blank', reason, human, '', source, {}, files, detail)

const isoOf = (epochMs: number): string =>
  new Date(epochMs).toISOString().replace(/\.\d{3}Z$/, '+00:00')

const mtimeIso = (path: string): string => {
  try {
    return isoOf(statSync(path).mtimeMs)
  } catch {
    return ''
  }
}

/** The largest data file one source read will load into memory. */
export const MAX_SOURCE_BYTES = 5 * 1024 * 1024

type CappedRead =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly tooLarge: boolean }

/**
 * Read a data file with a hard ceiling.
 *
 * The size is checked on the open descriptor and again on the bytes actually
 * read, so a file that grows between the check and the read is still refused
 * rather than loaded whole.
 */
const readCapped = (path: string): CappedRead => {
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch {
    return { ok: false, tooLarge: false }
  }
  try {
    const size = fstatSync(fd).size
    if (size > MAX_SOURCE_BYTES) return { ok: false, tooLarge: true }
    const buffer = Buffer.alloc(size + 1)
    const read = readSync(fd, buffer, 0, size + 1, 0)
    if (read > MAX_SOURCE_BYTES) return { ok: false, tooLarge: true }
    return {
      ok: true,
      text: buffer
        .subarray(0, read)
        .toString('utf8')
        .replace(/^\uFEFF/, ''),
    }
  } catch {
    return { ok: false, tooLarge: false }
  } finally {
    closeSync(fd)
  }
}

/** The blank card for a file that could not be read, naming the cap when it was the size. */
const unreadable = (path: string, content: { tooLarge: boolean }): SourceResult =>
  content.tooLarge
    ? blank(
        'file-too-large',
        `The file ${path} is larger than ${MAX_SOURCE_BYTES} bytes; it was not read.`,
        path,
        [path],
      )
    : blank('unreadable', `The file ${path} could not be read.`, path, [path])

/** Convert a named or compact recency window into milliseconds. */
export const windowMs = (value: unknown, fallback = DEFAULT_WINDOW_MS): number => {
  const text = String(value ?? '')
    .trim()
    .toLowerCase()
  if (text === 'daily' || text === 'day') return 86_400_000
  if (text === 'weekly' || text === 'week') return 7 * 86_400_000
  if (text === 'monthly' || text === 'month') return 30 * 86_400_000
  const match = /^(\d+)([hdwm])$/.exec(text)
  if (!match) return fallback
  const amount = Number(match[1])
  const unit = match[2]
  if (unit === 'h') return amount * 3_600_000
  if (unit === 'd') return amount * 86_400_000
  if (unit === 'w') return amount * 7 * 86_400_000
  return amount * 30 * 86_400_000
}

const isStale = (path: string, window: unknown, now: number): boolean => {
  try {
    return now - statSync(path).mtimeMs > windowMs(window)
  } catch {
    return false
  }
}

/** Translate a glob into a case-sensitive RegExp (`*`, `?`, `**`, `[...]`). */
export const globToRegExp = (pattern: string): RegExp => {
  let source = '^'
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index] as string
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        source += '.*'
        index += 1
      } else source += '[^/\\\\]*'
    } else if (char === '?') source += '[^/\\\\]'
    else if (char === '[') {
      const end = pattern.indexOf(']', index + 1)
      if (end === -1) source += '\\['
      else {
        const body = pattern.slice(index + 1, end)
        source += `[${body.startsWith('!') ? `^${body.slice(1)}` : body}]`
        index = end
      }
    } else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`${source}$`)
}

const expand = (path: string, context: SourceContext): string => {
  const text = path
    .replaceAll(WORKSPACE_VAR, context.workspaceDir)
    .replaceAll(PLUGIN_DATA_VAR, context.dataDir)
  return isAbsolute(text) ? text : join(context.workspaceDir, text)
}

const real = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

const inside = (path: string, root: string): boolean => {
  const rel = relative(real(root), real(path))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Expand a declared glob and resolve its static prefix, so the pattern is
 * compared against the same real path the containment check uses. Without
 * this a symlinked workspace (macOS `/var` -> `/private/var`) would never match.
 */
const realPattern = (pattern: string, context: SourceContext): string => {
  const segments = expand(pattern, context).split(sep).join('/').split('/')
  const staticParts: string[] = []
  for (const segment of segments) {
    if (/[*?[]/.test(segment)) break
    staticParts.push(segment)
  }
  const base = staticParts.join('/') || '.'
  const realBase = real(base).split(sep).join('/')
  return [realBase, ...segments.slice(staticParts.length)].filter(Boolean).join('/')
}

const permitted = (path: string, context: SourceContext): boolean => {
  if (inside(path, context.workspaceDir) || inside(path, context.dataDir)) return true
  return context.readGlobs.some((declared) =>
    globToRegExp(realPattern(declared, context)).test(path.split(sep).join('/')),
  )
}

class PermissionDenied extends Error {
  readonly declared: string
  readonly path: string

  constructor(declared: string, path: string) {
    super(`not permitted: ${path}`)
    this.declared = declared
    this.path = path
  }
}

const resolvePath = (path: string, context: SourceContext): string => {
  const candidate = real(expand(path, context))
  if (!permitted(candidate, context)) throw new PermissionDenied(path, candidate)
  return candidate
}

const firstMatch = (pattern: string, context: SourceContext): string | null => {
  if (!pattern) return null
  const expanded = expand(pattern, context)
  if (/[*?[]/.test(expanded)) {
    const matches = walkMatches(expanded).sort()
    for (const match of matches) {
      // Resolve before deciding: a match inside the tree may be a symlink out.
      const candidate = real(match)
      if (permitted(candidate, context)) return candidate
    }
    if (matches.length > 0) throw new PermissionDenied(pattern, real(matches[0] as string))
    if (!permitted(real(expanded), context)) throw new PermissionDenied(pattern, real(expanded))
    return null
  }
  const resolved = resolvePath(pattern, context)
  return existsSync(resolved) ? resolved : null
}

/** Most entries and directory levels one declared glob may walk. */
const WALK_ENTRIES = 10_000
const WALK_DEPTH = 16

const walkMatches = (pattern: string): string[] => {
  const normalised = pattern.split(sep).join('/')
  const segments = normalised.split('/')
  const staticParts: string[] = []
  for (const segment of segments) {
    if (/[*?[]/.test(segment)) break
    staticParts.push(segment)
  }
  const root = staticParts.join('/') || '.'
  const matcher = globToRegExp(normalised)
  const matches: string[] = []
  let visited = 0
  const walk = (dir: string, depth: number): void => {
    if (depth > WALK_DEPTH || visited >= WALK_ENTRIES) return
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const name of names) {
      if (visited >= WALK_ENTRIES) return
      visited += 1
      const full = join(dir, name)
      let isDir = false
      try {
        isDir = statSync(full).isDirectory()
      } catch {
        continue
      }
      // The caps bound a symlink loop or a huge tree; a real match is still
      // containment-checked by the caller.
      if (isDir) walk(full, depth + 1)
      else if (matcher.test(full.split(sep).join('/'))) matches.push(full)
    }
  }
  walk(root, 0)
  return matches
}

const number = (value: unknown): number | null => {
  if (typeof value === 'boolean' || value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

const scalar = (value: unknown): unknown => {
  if (typeof value === 'boolean') return value
  const parsed = number(value)
  if (parsed !== null) return Number.isInteger(parsed) ? Math.trunc(parsed) : parsed
  return value
}

const points = (values: readonly unknown[], limit = 30): number[] =>
  values
    .map(number)
    .filter((value): value is number => value !== null)
    .map((value) => (Number.isInteger(value) ? Math.trunc(value) : value))
    .slice(-limit)

const tableFromRows = (rows: readonly Record<string, unknown>[]): unknown[][] =>
  rows.map((row) => [row.primary ?? '', row.secondary ?? '', row.meta ?? ''])

const rowsFromMapping = (mapping: Record<string, unknown>, limit = 40): Record<string, string>[] =>
  Object.entries(mapping)
    .slice(0, limit)
    .map(([key, value]) => ({ primary: key, secondary: String(value), meta: '' }))

const JSON_OBJECT = /^\$(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/
const JSON_LIST = /^\$(?:\.[A-Za-z_][A-Za-z0-9_]*)+\[\*\]\.[A-Za-z_][A-Za-z0-9_]*$/

const selectorValid = (selector: unknown): boolean =>
  typeof selector === 'string' && (JSON_OBJECT.test(selector) || JSON_LIST.test(selector))

const walkPath = (document: unknown, pathPart: string): { found: boolean; node: unknown } => {
  let node: unknown = document
  for (const match of pathPart.matchAll(/\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
    const key = match[1] as string
    if (node === null || typeof node !== 'object' || Array.isArray(node) || !(key in node)) {
      return { found: false, node: null }
    }
    node = (node as Record<string, unknown>)[key]
  }
  return { found: true, node }
}

const jsonSelect = (document: unknown, selector: string): { found: boolean; node: unknown } => {
  if (JSON_LIST.test(selector)) {
    const [pathPart = '', field = ''] = selector.split('[*].')
    const { found, node } = walkPath(document, pathPart)
    if (!found || !Array.isArray(node)) return { found: false, node: [] }
    return {
      found: true,
      node: node
        .filter(
          (item): item is Record<string, unknown> =>
            item !== null && typeof item === 'object' && !Array.isArray(item) && field in item,
        )
        .map((item) => item[field]),
    }
  }
  return walkPath(document, selector)
}

const readJsonWatch = (source: Record<string, unknown>, context: SourceContext): SourceResult => {
  const selector = source.selector
  if (!selectorValid(selector)) {
    return blank(
      'bad-schema',
      `The JSON selector ${String(selector || '(none)')} is not one of the supported forms $.a.b or $.a[*].n.`,
    )
  }
  const declared = String(source.file ?? '')
  const path = firstMatch(declared, context)
  if (path === null) {
    return blank(
      'missing-file',
      `The data file ${String(resolve(expand(declared, context)))} does not exist yet.`,
      String(resolve(expand(declared, context))),
      [],
      {
        declared,
      },
    )
  }
  const content = readCapped(path)
  if (!content.ok) return unreadable(path, content)
  let document: unknown
  try {
    document = JSON.parse(content.text)
  } catch (error) {
    return blank(
      'bad-json',
      `The file ${path} did not parse: ${error instanceof Error ? error.message : 'invalid JSON'}.`,
      path,
      [path],
    )
  }
  const { found, node } = jsonSelect(document, selector as string)
  if (!found) {
    return blank(
      'missing-value',
      `The selector ${String(selector)} found no value in ${path}.`,
      path,
      [path],
    )
  }
  const values = Array.isArray(node) ? node : [node]
  const numeric = values.map(number).filter((value): value is number => value !== null)
  let value: unknown
  let rows: Record<string, string>[]
  if (node !== null && typeof node === 'object' && !Array.isArray(node)) {
    value = Object.keys(node).length
    rows = rowsFromMapping(node as Record<string, unknown>)
  } else if (Array.isArray(node)) {
    value = numeric.length > 0 ? numeric.reduce((sum, item) => sum + item, 0) : node.length
    rows = node.slice(0, 20).map((item, index) => ({
      primary: String(index),
      secondary: String(item),
      meta: '',
    }))
  } else {
    value = scalar(node)
    rows = [{ primary: String(selector), secondary: String(value), meta: '' }]
  }
  if (typeof value === 'number' && Number.isInteger(value)) value = Math.trunc(value)
  const stale = isStale(path, source.window, context.now)
  const bindings: Record<string, unknown> = {
    value,
    count:
      Array.isArray(node) || (node !== null && typeof node === 'object')
        ? Object.keys(node as object).length
        : 1,
    rows,
    table: tableFromRows(rows),
    asOf: mtimeIso(path),
    file: path.split(/[\\/]/).pop() ?? path,
  }
  if (numeric.length > 0) bindings.points = points(numeric)
  return stale
    ? result(
        'stale',
        'older-than-window',
        `The file ${path} has not changed since ${mtimeIso(path)}; showing its last good value.`,
        mtimeIso(path),
        path,
        bindings,
        [path],
        { selector },
      )
    : result(
        'ok',
        'ok',
        `Read ${String(selector)} from ${path}.`,
        mtimeIso(path),
        path,
        bindings,
        [path],
        { selector },
      )
}

const readCsvWatch = (source: Record<string, unknown>, context: SourceContext): SourceResult => {
  const declared = String(source.file ?? '')
  const path = firstMatch(declared, context)
  if (path === null) {
    const target = resolve(expand(declared, context))
    return blank(
      'missing-file',
      `The data file ${target} does not exist yet.`,
      String(target),
      [],
      { declared },
    )
  }
  const content = readCapped(path)
  if (!content.ok) return unreadable(path, content)
  let records: string[][]
  try {
    records = parseCsv(content.text, {
      delimiter: String(source.delimiter ?? ',') || ',',
      skip_empty_lines: false,
      relax_column_count: true,
    }) as string[][]
  } catch (error) {
    return blank(
      'bad-json',
      `The CSV file ${path} did not parse: ${error instanceof Error ? error.message : 'invalid CSV'}.`,
      path,
      [path],
    )
  }
  records = records.filter((row) => row.some((cell) => cell.trim()))
  if (records.length === 0)
    return blank('empty-file', `The CSV file ${path} is empty.`, path, [path])
  const header = (records[0] ?? []).map((cell) => cell.trim())
  const keyName = String(source.keyColumn ?? '')
  const valueName = String(source.valueColumn ?? '')
  const dateName = String(source.dateColumn ?? '').trim()
  const lower = header.map((cell) => cell.toLowerCase())
  const declaredColumns = [keyName, valueName, dateName].filter(Boolean)
  const missing = declaredColumns.filter((name) => !lower.includes(name.toLowerCase()))
  if (missing.length > 0) {
    return blank(
      'bad-schema',
      `The CSV file ${path} is missing the column(s) ${missing.join(', ')}.`,
      path,
      [path],
      { columns: header },
    )
  }
  const keyAt = lower.indexOf(keyName.toLowerCase())
  const valueAt = lower.indexOf(valueName.toLowerCase())
  const dateAt = dateName ? lower.indexOf(dateName.toLowerCase()) : null
  let mode = String(source.aggregate ?? 'sum').toLowerCase()
  if (!['sum', 'count', 'latest', 'min', 'max'].includes(mode)) mode = 'sum'

  const parsed: { key: string; raw: string; value: number | null; when: number | null }[] = []
  for (const row of records.slice(1)) {
    if (row.length !== header.length) continue
    const raw = (row[valueAt] ?? '').trim()
    const parsedValue = number(raw)
    if (mode !== 'count' && parsedValue === null) continue
    parsed.push({
      key: (row[keyAt] ?? '').trim(),
      raw,
      value: parsedValue,
      when: dateAt === null ? null : Date.parse(row[dateAt] ?? ''),
    })
  }
  if (parsed.length === 0)
    return blank('no-rows', `The CSV file ${path} has no valid rows.`, path, [path])

  const window = source.window
  const cutoff = dateAt !== null && window ? context.now - windowMs(window) : null
  const selected = parsed.filter(
    (item) =>
      cutoff === null || item.when === null || Number.isNaN(item.when) || item.when >= cutoff,
  )
  if (selected.length === 0 && mode !== 'count') {
    return blank(
      'no-rows',
      `No rows in the CSV file ${path} fall inside the ${String(window ?? '24h')} window.`,
      path,
      [path],
      { columns: header, dateColumn: dateName },
    )
  }
  const values = selected
    .map((item) => item.value)
    .filter((value): value is number => value !== null)
  let value: number
  if (mode === 'count') value = selected.length
  else if (values.length === 0) value = 0
  else if (mode === 'latest') value = values[values.length - 1] as number
  else if (mode === 'min') value = Math.min(...values)
  else if (mode === 'max') value = Math.max(...values)
  else value = values.reduce((sum, item) => sum + item, 0)
  if (Number.isInteger(value)) value = Math.trunc(value)
  const rows = selected.map((item) => ({ primary: item.key, secondary: item.raw, meta: '' }))
  const stale = isStale(path, window ?? '24h', context.now)
  const bindings = {
    value,
    count: selected.length,
    rowsSeen: selected.length,
    rows,
    table: tableFromRows(rows),
    points: points(selected.map((item) => item.value)),
    file: path.split(/[\\/]/).pop() ?? path,
    columns: header,
  }
  return stale
    ? result(
        'stale',
        'older-than-window',
        `The file ${path} has not changed since ${mtimeIso(path)}; showing its last good value.`,
        mtimeIso(path),
        path,
        bindings,
        [path],
      )
    : result(
        'ok',
        'ok',
        `Read ${selected.length} rows from ${path}.`,
        mtimeIso(path),
        path,
        bindings,
        [path],
      )
}

const CHECKBOX = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/
const DUE = /due:\s*([^\s)]+)/i
const HEADING = /^(#{1,6})\s+(.*)$/

const readMarkdownWatch = (
  source: Record<string, unknown>,
  context: SourceContext,
): SourceResult => {
  const declared = String(source.file ?? '')
  const path = firstMatch(declared, context)
  if (path === null) {
    return blank('missing-file', `The file ${declared} does not exist yet.`, declared, [], {
      declared,
    })
  }
  const content = readCapped(path)
  if (!content.ok) return unreadable(path, content)
  let lines: string[]
  try {
    lines = content.text.split(/\r?\n/)
  } catch (error) {
    return blank(
      'unreadable',
      `The file ${path} could not be read: ${error instanceof Error ? error.message : 'unreadable'}.`,
      path,
      [path],
    )
  }
  const heading = source.heading
  const headings =
    typeof heading === 'string' ? [heading] : Array.isArray(heading) ? heading.map(String) : []
  let active = headings.length === 0
  const items: { text: string; done: boolean; due: string }[] = []
  for (const line of lines) {
    const headingMatch = HEADING.exec(line)
    if (headingMatch) {
      const title = (headingMatch[2] ?? '').trim()
      active =
        headings.length === 0 ||
        headings.some((item) => title.toLowerCase().includes(item.toLowerCase()))
      continue
    }
    if (!active) continue
    const box = CHECKBOX.exec(line)
    if (!box) continue
    const text = (box[2] ?? '').trim()
    const dueMatch = DUE.exec(text)
    const due = dueMatch ? (dueMatch[1] ?? '') : ''
    items.push({
      text: text.replace(DUE, '').trim(),
      done: (box[1] ?? '').toLowerCase() === 'x',
      due,
    })
  }
  if (items.length === 0) {
    return blank(
      'no-rows',
      `The markdown file ${path} has no checkboxes${heading ? ` under ${String(heading)}` : ''}.`,
      path,
      [path],
    )
  }
  const open = items.filter((item) => !item.done)
  const done = items.length - open.length
  const dueValues = open
    .map((item) => item.due)
    .filter(Boolean)
    .sort()
  const today = new Date(context.now).toISOString().slice(0, 10)
  const overdue = dueValues.some((due) => due < today)
  const dueToday = dueValues.some((due) => due === today)
  const tone = overdue ? 'attention' : dueToday ? 'warn' : 'ok'
  const stale = source.window ? isStale(path, source.window, context.now) : false
  const bindings: Record<string, unknown> = {
    value: open.length,
    openCount: open.length,
    doneCount: done,
    count: items.length,
    items,
    tone,
    rows: items.map((item) => ({
      primary: item.text,
      secondary: item.done ? 'done' : 'open',
      meta: item.due,
    })),
    file: path.split(/[\\/]/).pop() ?? path,
  }
  if (dueValues.length > 0) bindings.nextDue = dueValues[0]
  return stale
    ? result(
        'stale',
        'older-than-window',
        `The file ${path} has not changed since ${mtimeIso(path)}; showing its last good value.`,
        mtimeIso(path),
        path,
        bindings,
        [path],
        { checkboxes: items.length },
      )
    : result(
        'ok',
        'ok',
        `${open.length} open and ${done} done in ${path}.`,
        mtimeIso(path),
        path,
        bindings,
        [path],
        { checkboxes: items.length },
      )
}

const readManualMetric = (
  source: Record<string, unknown>,
  context: SourceContext,
): SourceResult => {
  const declared =
    typeof source.file === 'string' && source.file.startsWith(PLUGIN_DATA_VAR)
      ? source.file
      : `${PLUGIN_DATA_VAR}/manual.json`
  const path = resolvePath(declared, context)
  if (!existsSync(path)) {
    return blank('missing-file', `The manual metric file ${path} does not exist yet.`, path, [path])
  }
  const content = readCapped(path)
  if (!content.ok) return unreadable(path, content)
  let document: unknown
  try {
    document = JSON.parse(content.text)
  } catch (error) {
    return blank(
      'bad-json',
      `The manual metric file ${path} did not parse: ${error instanceof Error ? error.message : 'invalid JSON'}.`,
      path,
      [path],
    )
  }
  if (document === null || typeof document !== 'object' || Array.isArray(document)) {
    return blank('bad-json', `The manual metric file ${path} must be a JSON object.`, path, [path])
  }
  const record = document as Record<string, unknown>
  const rawValue = number(record.value)
  if (rawValue === null) {
    return blank('bad-value', `The manual metric file ${path} has no numeric value.`, path, [path])
  }
  const value = Number.isInteger(rawValue) ? Math.trunc(rawValue) : rawValue
  const updated = String(record.updatedAt ?? '')
  const history = Array.isArray(record.history) ? record.history : []
  const series = points(
    history
      .filter(
        (entry): entry is Record<string, unknown> => entry !== null && typeof entry === 'object',
      )
      .map((entry) => entry.value),
  )
  const updatedMs = updated ? Date.parse(updated) : Number.NaN
  const stale =
    Boolean(updated) &&
    !Number.isNaN(updatedMs) &&
    context.now - updatedMs > windowMs(source.cadence)
  const bindings: Record<string, unknown> = {
    value,
    unit: String(record.unit ?? ''),
    history: series,
    lastUpdated: updated,
    count: series.length || 1,
    points: series,
    file: path.split(/[\\/]/).pop() ?? path,
  }
  if (record.target !== undefined) bindings.target = scalar(record.target)
  if (series.length >= 2) {
    bindings.delta = scalar(
      (series[series.length - 1] as number) - (series[series.length - 2] as number),
    )
  }
  const rows = history
    .filter(
      (entry): entry is Record<string, unknown> => entry !== null && typeof entry === 'object',
    )
    .map((entry) => ({
      primary: String(entry.at ?? ''),
      secondary: String(entry.value ?? ''),
      meta: '',
    }))
  if (rows.length > 0) {
    bindings.rows = rows
    bindings.table = tableFromRows(rows)
  }
  return stale
    ? result(
        'stale',
        'older-than-window',
        `The manual value was last updated at ${updated}; showing that last good value.`,
        updated || mtimeIso(path),
        path,
        bindings,
        [path],
      )
    : result(
        'ok',
        'ok',
        `Manual value ${value} read from ${path}.`,
        updated || mtimeIso(path),
        path,
        bindings,
        [path],
      )
}

const READERS: Record<
  string,
  (source: Record<string, unknown>, context: SourceContext) => SourceResult
> = {
  'json-watch': readJsonWatch,
  'csv-watch': readCsvWatch,
  'markdown-watch': readMarkdownWatch,
  'manual-metric': readManualMetric,
}

/** Read one declared data source; never throws. */
export const readSource = (source: unknown, context: SourceContext): SourceResult => {
  if (source === null || typeof source !== 'object' || Array.isArray(source)) {
    return blank('bad-schema', 'The data source declaration is not an object.')
  }
  const declaration = source as Record<string, unknown>
  const sourceType = String(declaration.type ?? '')
  const reader = READERS[sourceType]
  if (reader === undefined) {
    return blank('unknown-source', `The source type ${sourceType || '(none)'} is not executable.`)
  }
  try {
    return reader(declaration, context)
  } catch (error) {
    if (error instanceof PermissionDenied) {
      return blank(
        'permission-denied',
        `The plugin may not read ${error.path}: it is outside the workspace and the plugin's data directory, and no declared read glob covers ${error.declared}.`,
        error.path,
        [],
        { declared: error.declared },
      )
    }
    return blank(
      'source-error',
      `The ${sourceType} source could not be read: ${error instanceof Error ? error.message : 'unknown error'}.`,
      '',
      [],
      { exception: error instanceof Error ? error.name : 'Unknown' },
    )
  }
}
