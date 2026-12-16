import { inflateRawSync } from 'node:zlib'
import type { WorkbookRow } from '../../shared/workbook'
import { MAX_WORKBOOK_BYTES } from './workbook-files'
import { parseWorkbookRow, WorkbookParseError } from './workbook-row'
import {
  type FormatSpec,
  MAX_CELL_FORMATS,
  MAX_NUM_FORMATS,
  MAX_STYLES_BYTES,
  PLAIN_DECIMAL,
  PLAIN_SPEC,
  percentDisplay,
  resolveFormat,
  serialToIsoDate,
} from './xlsx-format'

/*
 * A small .xlsx reader, ported from v0.1.2's standard-library excel reader.
 * It reads the first declared worksheet, cell values only, and keeps numeric
 * cell text exactly as the workbook stores it: money never becomes a float.
 */

const END_OF_CENTRAL_DIRECTORY = 0x06054b50
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50
const LOCAL_FILE_HEADER = 0x04034b50
const STORED = 0
const DEFLATED = 8
/**
 * Excel's own column ceiling (XFD); a larger reference is a malformed
 * workbook, not a 300M array. Exported as the one column bound shared with
 * the CSV mapped reader.
 */
export const MAX_COLUMNS = 16_384

interface ZipEntry {
  readonly method: number
  readonly compressedSize: number
  readonly localOffset: number
}

/** Distinguishes a missing chosen sheet from an unreadable workbook. */
export class MissingSheetError extends WorkbookParseError {
  constructor() {
    super('malformed_xlsx')
  }
}

const malformed = (record?: number): WorkbookParseError =>
  new WorkbookParseError('malformed_xlsx', record)

/** Reads a zip's central directory; only what an xlsx needs (no zip64, no encryption). */
const zipEntries = (buffer: Buffer): Map<string, ZipEntry> => {
  try {
    let end = -1
    const lowest = Math.max(0, buffer.length - 0xffff - 22)
    for (let at = buffer.length - 22; at >= lowest; at--) {
      if (buffer.readUInt32LE(at) === END_OF_CENTRAL_DIRECTORY) {
        end = at
        break
      }
    }
    if (end < 0) throw malformed()
    const count = buffer.readUInt16LE(end + 10)
    const offset = buffer.readUInt32LE(end + 16)
    const entries = new Map<string, ZipEntry>()
    let at = offset
    for (let index = 0; index < count; index++) {
      if (buffer.readUInt32LE(at) !== CENTRAL_DIRECTORY_ENTRY) throw malformed()
      const method = buffer.readUInt16LE(at + 10)
      const compressedSize = buffer.readUInt32LE(at + 20)
      const nameLength = buffer.readUInt16LE(at + 28)
      const extraLength = buffer.readUInt16LE(at + 30)
      const commentLength = buffer.readUInt16LE(at + 32)
      const localOffset = buffer.readUInt32LE(at + 42)
      const name = buffer.toString('utf8', at + 46, at + 46 + nameLength)
      entries.set(name, { method, compressedSize, localOffset })
      at += 46 + nameLength + extraLength + commentLength
    }
    return entries
  } catch (error) {
    if (error instanceof WorkbookParseError) throw error
    throw malformed()
  }
}

const tooLarge = (): WorkbookParseError => new WorkbookParseError('file_too_large')

/** Bytes the decoded workbook may still produce; every part read draws from the same budget. */
interface Budget {
  remaining: number
}

const entryData = (buffer: Buffer, entry: ZipEntry, budget: Budget): Buffer => {
  try {
    const at = entry.localOffset
    if (buffer.readUInt32LE(at) !== LOCAL_FILE_HEADER) throw malformed()
    const nameLength = buffer.readUInt16LE(at + 26)
    const extraLength = buffer.readUInt16LE(at + 28)
    const start = at + 30 + nameLength + extraLength
    const data = buffer.subarray(start, start + entry.compressedSize)
    if (budget.remaining <= 0) throw tooLarge()
    if (entry.method === STORED) {
      if (data.length > budget.remaining) throw tooLarge()
      budget.remaining -= data.length
      return data
    }
    if (entry.method === DEFLATED) {
      // A zip bomb is bounded here, not after it has already been inflated.
      const inflated = inflateRawSync(data, { maxOutputLength: budget.remaining })
      budget.remaining -= inflated.length
      return inflated
    }
    throw malformed()
  } catch (error) {
    if (error instanceof WorkbookParseError) throw error
    if (error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE')
      throw tooLarge()
    throw malformed()
  }
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

/** Decodes the five XML entities and numeric character references. */
const decodeXml = (text: string): string =>
  text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    return ENTITIES[body] ?? whole
  })

/** One attribute from an element's opening tag; names are matched exactly. */
const attribute = (tag: string, name: string): string | undefined => {
  const match = tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))
  return match?.[1]
}

interface XmlEvent {
  readonly kind: 'open' | 'close' | 'self' | 'text'
  readonly name: string
  readonly attrs: string
  readonly text: string
}

const localName = (name: string): string => name.slice(name.indexOf(':') + 1)

/**
 * A single-pass XML tokenizer: every character is visited once, so an
 * unclosed tag costs a scan, not a backtrack over the rest of the part.
 */
const xmlEvents = function* (xml: string): Generator<XmlEvent> {
  let at = 0
  while (at < xml.length) {
    const lt = xml.indexOf('<', at)
    if (lt < 0) {
      yield { kind: 'text', name: '', attrs: '', text: decodeXml(xml.slice(at)) }
      return
    }
    if (lt > at) yield { kind: 'text', name: '', attrs: '', text: decodeXml(xml.slice(at, lt)) }
    if (xml.startsWith('<!--', lt)) {
      const close = xml.indexOf('-->', lt + 4)
      if (close < 0) throw malformed()
      at = close + 3
      continue
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const close = xml.indexOf(']]>', lt + 9)
      if (close < 0) throw malformed()
      yield { kind: 'text', name: '', attrs: '', text: xml.slice(lt + 9, close) }
      at = close + 3
      continue
    }
    if (xml.startsWith('<?', lt)) {
      const close = xml.indexOf('?>', lt + 2)
      if (close < 0) throw malformed()
      at = close + 2
      continue
    }
    if (xml.startsWith('<!', lt)) {
      const close = xml.indexOf('>', lt + 2)
      if (close < 0) throw malformed()
      at = close + 1
      continue
    }
    const gt = xml.indexOf('>', lt + 1)
    if (gt < 0) throw malformed()
    let body = xml.slice(lt + 1, gt)
    const closing = body.startsWith('/')
    if (closing) body = body.slice(1)
    const selfClosing = body.endsWith('/')
    if (selfClosing) body = body.slice(0, -1)
    const name = body.match(/^[^\s/>]+/)?.[0] ?? ''
    if (!name) throw malformed()
    yield {
      kind: closing ? 'close' : selfClosing ? 'self' : 'open',
      name: localName(name),
      attrs: body.slice(name.length),
      text: '',
    }
    at = gt + 1
  }
}

const sharedStrings = (xml: string): string[] => {
  const strings: string[] = []
  let inItem = false
  let inPhonetic = false
  let inText = false
  let text: string[] = []
  for (const event of xmlEvents(xml)) {
    if (event.kind === 'text') {
      if (inItem && inText && !inPhonetic) text.push(event.text)
      continue
    }
    if (event.kind === 'open' || event.kind === 'self') {
      if (event.name === 'si') {
        if (event.kind === 'self') strings.push('')
        else {
          inItem = true
          text = []
        }
      } else if (inItem && event.name === 'rPh' && event.kind === 'open') inPhonetic = true
      else if (inItem && event.name === 't' && event.kind === 'open') inText = true
      continue
    }
    if (event.name === 't') inText = false
    else if (event.name === 'rPh') inPhonetic = false
    else if (event.name === 'si') {
      if (!inItem) throw malformed()
      inItem = false
      strings.push(text.join(''))
    }
  }
  if (inItem || inText) throw malformed()
  return strings
}

/** 'A' -> 0, 'B' -> 1, 'AA' -> 26; -1 when the reference has no letters. */
const columnIndex = (reference: string): number => {
  const letters = reference.match(/^[A-Za-z]+/)?.[0] ?? ''
  let index = 0
  for (const letter of letters.toUpperCase()) index = index * 26 + (letter.charCodeAt(0) - 64)
  return index - 1
}

/**
 * Sparse-sheet materialisation budgets, shared by the legacy row reader and
 * the mapped grid reader. A sheet that pads tens of thousands of rows out to
 * column XFD would allocate unbounded memory from a tiny compressed file;
 * instead, total allocated slots (padding included) cap at 2,000,000 and
 * retained rows at 200,000. Legitimate sales sheets sit far below both.
 * Exceeding either refuses as file_too_large, during the parse, before the
 * memory is spent.
 */
export const MAX_SHEET_CELLS = 2_000_000
export const MAX_SHEET_ROWS = 200_000

interface SheetBudget {
  slots: number
  rows: number
}

const chargeSlots = (budget: SheetBudget, slots: number): void => {
  budget.slots += slots
  if (budget.slots > MAX_SHEET_CELLS) throw new WorkbookParseError('file_too_large')
}

const chargeRow = (budget: SheetBudget): void => {
  budget.rows += 1
  if (budget.rows > MAX_SHEET_ROWS) throw new WorkbookParseError('file_too_large')
}

interface SheetRows {
  /** The first non-blank row is the header; every later non-blank row follows in file order. */
  readonly rows: string[][]
}

interface Cell {
  readonly attrs: string
  readonly value: string[]
  readonly inline: string[]
  inValue: boolean
  textDepth: number
  phoneticDepth: number
}

const sheetRows = (xml: string, shared: string[]): SheetRows => {
  const rows: string[][] = []
  const budget: SheetBudget = { slots: 0, rows: 0 }
  let row: string[] | null = null
  let cell: Cell | null = null
  let nextColumn = 0
  const finishCell = (): void => {
    if (!cell || !row) {
      cell = null
      return
    }
    const reference = attribute(cell.attrs, 'r')
    const column = reference === undefined ? nextColumn : columnIndex(reference)
    if (column < 0 || column >= MAX_COLUMNS) throw malformed()
    nextColumn = column + 1
    const kind = attribute(cell.attrs, 't')
    let value = ''
    if (kind === 'inlineStr') value = cell.inline.join('')
    else {
      const raw = cell.value.join('')
      if (kind === 's') {
        const index = Number.parseInt(raw, 10)
        if (!Number.isInteger(index) || index < 0 || index >= shared.length) throw malformed()
        value = shared[index] ?? ''
      } else if (kind === 'b') value = raw.trim() === '1' ? 'TRUE' : 'FALSE'
      else value = raw
    }
    // A sparse cell pads the gap with empty text; the row grows monotonically.
    // The padding is charged to the sheet budget BEFORE it is allocated.
    chargeSlots(budget, column >= row.length ? column - row.length + 1 : 1)
    while (row.length < column) row.push('')
    row[column] = value
    cell = null
  }
  for (const event of xmlEvents(xml)) {
    if (event.kind === 'text') {
      if (cell?.inValue) cell.value.push(event.text)
      else if (cell && cell.textDepth > 0 && cell.phoneticDepth === 0) cell.inline.push(event.text)
      continue
    }
    if (event.kind === 'open' || event.kind === 'self') {
      if (event.name === 'row') {
        if (event.kind === 'self') continue
        if (row) throw malformed()
        row = []
        nextColumn = 0
      } else if (event.name === 'c') {
        if (!row || cell) throw malformed()
        cell = {
          attrs: event.attrs,
          value: [],
          inline: [],
          inValue: false,
          textDepth: 0,
          phoneticDepth: 0,
        }
        if (event.kind === 'self') finishCell()
      } else if (event.name === 'v' && cell && event.kind === 'open') cell.inValue = true
      else if (event.name === 'rPh' && cell && event.kind === 'open') cell.phoneticDepth++
      else if (event.name === 't' && cell && event.kind === 'open') cell.textDepth++
      continue
    }
    if (event.name === 'v' && cell) cell.inValue = false
    else if (event.name === 'rPh' && cell && cell.phoneticDepth > 0) cell.phoneticDepth--
    else if (event.name === 't' && cell && cell.textDepth > 0) cell.textDepth--
    else if (event.name === 'c') finishCell()
    else if (event.name === 'row') {
      if (!row || cell) throw malformed()
      while (row.length > 0 && (row.at(-1) ?? '').trim() === '') row.pop()
      if (row.some((value) => value.trim() !== '')) {
        chargeRow(budget)
        rows.push(row)
      }
      row = null
    }
  }
  if (row || cell) throw malformed()
  return { rows }
}

/** The worksheet part to read: first declared tab, else first worksheet in archive order. */
const firstSheetPart = (entries: Map<string, ZipEntry>, part: (name: string) => string): string => {
  const worksheets = [...entries.keys()]
    .filter((name) => name.startsWith('xl/worksheets/') && name.endsWith('.xml'))
    .sort()
  if (worksheets.length === 0) throw malformed()
  const workbook = entries.has('xl/workbook.xml') ? part('xl/workbook.xml') : undefined
  const relationships = entries.has('xl/_rels/workbook.xml.rels')
    ? part('xl/_rels/workbook.xml.rels')
    : undefined
  if (workbook !== undefined && relationships !== undefined) {
    const targets = new Map<string, string>()
    for (const match of relationships.matchAll(/<(?:[\w]+:)?Relationship\b([^>]*)>/g)) {
      const tag = match[1] ?? ''
      const id = attribute(tag, 'Id')
      const target = attribute(tag, 'Target')
      if (id && target) targets.set(id, target)
    }
    for (const match of workbook.matchAll(/<(?:[\w]+:)?sheet\b([^>]*)>/g)) {
      const tag = match[1] ?? ''
      const id = tag.match(/\b(?:[\w]+:)?id="([^"]+)"/)?.[1]
      const target = id ? targets.get(id) : undefined
      if (!target) continue
      const name = target.startsWith('/') ? target.slice(1) : `xl/${target}`
      if (entries.has(name)) return name
    }
  }
  const first = worksheets[0]
  if (!first) throw malformed()
  return first
}

const REQUIRED = ['id', 'text', 'amount_cents', 'updated_at'] as const

/** Maps a sheet's header row to the four required columns, ignoring case and other columns. */
const headerColumns = (header: string[], record: number): Record<string, number> => {
  const normalized = header.map((cell) => cell.trim().toLowerCase())
  const columns: Record<string, number> = {}
  for (const name of REQUIRED) {
    const at = normalized.indexOf(name)
    if (at < 0) throw new WorkbookParseError('bad_header', record)
    columns[name] = at
  }
  return columns
}

/**
 * Reads the first worksheet of an .xlsx workbook as a table of string cells.
 * The first declared tab wins; blank rows are dropped and trailing empty
 * cells are trimmed. Numeric cells keep the exact text the workbook stores,
 * and `maxBytes` bounds everything inflation may produce.
 */
export const readXlsxRows = (data: Buffer, maxBytes: number = MAX_WORKBOOK_BYTES): string[][] => {
  try {
    const entries = zipEntries(data)
    const budget: Budget = { remaining: maxBytes }
    const part = (name: string): string => {
      const entry = entries.get(name)
      if (!entry) throw malformed()
      return entryData(data, entry, budget).toString('utf8')
    }
    const shared = entries.has('xl/sharedStrings.xml')
      ? sharedStrings(part('xl/sharedStrings.xml'))
      : []
    return sheetRows(part(firstSheetPart(entries, part)), shared).rows
  } catch (error) {
    if (error instanceof WorkbookParseError) throw error
    throw malformed()
  }
}

/**
 * One grid cell for the mapped sales mode. `display` is what the user sees
 * (percent and date formats applied), `canonical` is the exact stored text
 * kept for later arithmetic, and `numeric` says the stored cell was a number
 * (money amounts are validated from this, never from display text).
 */
export interface GridCell {
  readonly display: string
  readonly canonical: string
  readonly numeric: boolean
}

export const emptyGridCell: GridCell = { display: '', canonical: '', numeric: false }

const NUMERIC_TEXT = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
interface CellFormats {
  /** Per cellXfs index, the resolved format. Lookup only; no rescans per cell. */
  readonly specs: FormatSpec[]
  /** True when a styles part existed but could not be honoured (over a cap, or unreadable). */
  readonly unreadable: boolean
}

/**
 * The cellXfs formats from styles.xml, resolved once into FormatSpecs. A
 * workbook with no styles part keeps the values-only read; a styles part
 * that cannot be read (or is over a stated cap) reads as plain values and
 * reports `unreadable`, never a reason to refuse the file.
 */
const cellFormats = (xml: string): CellFormats => {
  const byIndex: number[] = []
  const codes = new Map<number, string>()
  let section: 'numFmts' | 'cellXfs' | null = null
  let unreadable = false
  try {
    for (const event of xmlEvents(xml)) {
      if (event.kind === 'open' || event.kind === 'self') {
        if (event.name === 'numFmts') section = 'numFmts'
        else if (event.name === 'cellXfs') section = 'cellXfs'
        else if (event.name === 'numFmt' && section === 'numFmts') {
          if (codes.size >= MAX_NUM_FORMATS) {
            unreadable = true
            continue
          }
          const id = Number.parseInt(attribute(event.attrs, 'numFmtId') ?? '', 10)
          if (Number.isInteger(id))
            codes.set(id, decodeXml(attribute(event.attrs, 'formatCode') ?? ''))
        } else if (event.name === 'xf' && section === 'cellXfs') {
          if (byIndex.length >= MAX_CELL_FORMATS) {
            unreadable = true
            continue
          }
          const id = Number.parseInt(attribute(event.attrs, 'numFmtId') ?? '0', 10)
          byIndex.push(Number.isInteger(id) ? id : 0)
        }
        continue
      }
      if (event.kind === 'close' && (event.name === 'numFmts' || event.name === 'cellXfs'))
        section = null
    }
  } catch {
    return { specs: [], unreadable: true }
  }
  const resolved = new Map<number, FormatSpec>()
  const specs = byIndex.map((fmtId) => {
    const existing = resolved.get(fmtId)
    if (existing) return existing
    const spec = resolveFormat(fmtId, codes.get(fmtId) ?? '')
    resolved.set(fmtId, spec)
    return spec
  })
  return { specs, unreadable }
}

const PLAIN_FORMATS: CellFormats = { specs: [], unreadable: false }

/**
 * A numeric cell as its format shows it, by resolved-spec lookup only. Every
 * other format keeps the stored text exactly.
 */
const MAX_FORMATTED_RAW_CHARS = 64

const formattedNumber = (raw: string, style: string | undefined, formats: CellFormats): string => {
  if (raw.length > MAX_FORMATTED_RAW_CHARS || !PLAIN_DECIMAL.test(raw)) return raw
  const index = Number.parseInt(style ?? '0', 10)
  const spec =
    Number.isInteger(index) && index >= 0 ? (formats.specs[index] ?? PLAIN_SPEC) : PLAIN_SPEC
  if (spec.kind === 'percent') return percentDisplay(raw, spec.places)
  if (spec.kind === 'date') return serialToIsoDate(raw)
  return raw
}

interface DeclaredSheet {
  readonly name: string
  readonly part: string
}

/** The declared tabs in workbook order, resolved to archive parts; null when undeclared. */
const declaredSheets = (
  entries: Map<string, ZipEntry>,
  part: (name: string) => string,
): DeclaredSheet[] | null => {
  if (!entries.has('xl/workbook.xml') || !entries.has('xl/_rels/workbook.xml.rels')) return null
  try {
    const targets = new Map<string, string>()
    for (const match of part('xl/_rels/workbook.xml.rels').matchAll(
      /<(?:[\w]+:)?Relationship\b([^>]*)>/g,
    )) {
      const tag = match[1] ?? ''
      const id = attribute(tag, 'Id')
      const target = attribute(tag, 'Target')
      if (id && target) targets.set(id, target)
    }
    const sheets: DeclaredSheet[] = []
    for (const match of part('xl/workbook.xml').matchAll(/<(?:[\w]+:)?sheet\b([^>]*)>/g)) {
      const tag = match[1] ?? ''
      const name = attribute(tag, 'name')
      const id = tag.match(/\b(?:[\w]+:)?id="([^"]+)"/)?.[1]
      const target = id ? targets.get(id) : undefined
      if (name === undefined || !target) continue
      const decoded = decodeXml(name)
      // Names over 255 chars can never be selected (the preview request caps
      // sheet names there): skip them quietly instead of offering a tab the
      // renderer cannot ask for.
      if (decoded.length > 255) continue
      const resolved = target.startsWith('/') ? target.slice(1) : `xl/${target}`
      if (entries.has(resolved)) sheets.push({ name: decoded, part: resolved })
    }
    return sheets.length > 0 ? sheets : null
  } catch (error) {
    if (error instanceof WorkbookParseError) throw error
    return null
  }
}

/** The workbook's declared tab names in display order; [] when unreadable. */
export const readXlsxSheetNames = (
  data: Buffer,
  maxBytes: number = MAX_WORKBOOK_BYTES,
): string[] => {
  try {
    const entries = zipEntries(data)
    const budget: Budget = { remaining: maxBytes }
    const part = (name: string): string => {
      const entry = entries.get(name)
      if (!entry) throw malformed()
      return entryData(data, entry, budget).toString('utf8')
    }
    return declaredSheets(entries, part)?.map((sheet) => sheet.name) ?? []
  } catch (error) {
    if (error instanceof WorkbookParseError) throw error
    throw malformed()
  }
}

interface GridCellState {
  readonly attrs: string
  readonly value: string[]
  readonly inline: string[]
  inValue: boolean
  textDepth: number
  phoneticDepth: number
}

/** One worksheet as typed grid cells, blank rows dropped and trailing empties trimmed. */
const sheetGrid = (xml: string, shared: string[], formats: CellFormats): GridCell[][] => {
  const rows: GridCell[][] = []
  const budget: SheetBudget = { slots: 0, rows: 0 }
  let row: GridCell[] | null = null
  let cell: GridCellState | null = null
  let nextColumn = 0
  const finishCell = (): void => {
    if (!cell || !row) {
      cell = null
      return
    }
    const reference = attribute(cell.attrs, 'r')
    const column = reference === undefined ? nextColumn : columnIndex(reference)
    if (column < 0 || column >= MAX_COLUMNS) throw malformed()
    nextColumn = column + 1
    const kind = attribute(cell.attrs, 't')
    let grid: GridCell
    if (kind === 'inlineStr') {
      const text = cell.inline.join('')
      grid = { display: text, canonical: text, numeric: false }
    } else {
      const raw = cell.value.join('')
      if (kind === 's') {
        const index = Number.parseInt(raw, 10)
        if (!Number.isInteger(index) || index < 0 || index >= shared.length) throw malformed()
        const text = shared[index] ?? ''
        grid = { display: text, canonical: text, numeric: false }
      } else if (kind === 'b') {
        const text = raw.trim() === '1' ? 'TRUE' : 'FALSE'
        grid = { display: text, canonical: text, numeric: false }
      } else if ((kind === undefined || kind === 'n') && NUMERIC_TEXT.test(raw.trim())) {
        const canonical = raw.trim()
        grid = {
          display: formattedNumber(canonical, attribute(cell.attrs, 's'), formats),
          canonical,
          numeric: true,
        }
      } else {
        grid = { display: raw, canonical: raw, numeric: false }
      }
    }
    // Charged before allocation, as in the legacy reader.
    chargeSlots(budget, column >= row.length ? column - row.length + 1 : 1)
    while (row.length < column) row.push(emptyGridCell)
    row[column] = grid
    cell = null
  }
  for (const event of xmlEvents(xml)) {
    if (event.kind === 'text') {
      if (cell?.inValue) cell.value.push(event.text)
      else if (cell && cell.textDepth > 0 && cell.phoneticDepth === 0) cell.inline.push(event.text)
      continue
    }
    if (event.kind === 'open' || event.kind === 'self') {
      if (event.name === 'row') {
        if (event.kind === 'self') continue
        if (row) throw malformed()
        row = []
        nextColumn = 0
      } else if (event.name === 'c') {
        if (!row || cell) throw malformed()
        cell = {
          attrs: event.attrs,
          value: [],
          inline: [],
          inValue: false,
          textDepth: 0,
          phoneticDepth: 0,
        }
        if (event.kind === 'self') finishCell()
      } else if (event.name === 'v' && cell && event.kind === 'open') cell.inValue = true
      else if (event.name === 'rPh' && cell && event.kind === 'open') cell.phoneticDepth++
      else if (event.name === 't' && cell && event.kind === 'open') cell.textDepth++
      continue
    }
    if (event.name === 'v' && cell) cell.inValue = false
    else if (event.name === 'rPh' && cell && cell.phoneticDepth > 0) cell.phoneticDepth--
    else if (event.name === 't' && cell && cell.textDepth > 0) cell.textDepth--
    else if (event.name === 'c') finishCell()
    else if (event.name === 'row') {
      if (!row || cell) throw malformed()
      while (row.length > 0 && (row.at(-1)?.display ?? '').trim() === '') row.pop()
      if (row.some((grid) => grid.display.trim() !== '')) {
        chargeRow(budget)
        rows.push(row)
      }
      row = null
    }
  }
  if (row || cell) throw malformed()
  return rows
}

export interface XlsxGridRead {
  readonly rows: GridCell[][]
  /** True when a styles part existed but was over a cap or unreadable, so values show as stored. */
  readonly formattingUnreadable: boolean
}

/**
 * Reads one worksheet (by declared tab name, else the first declared tab,
 * else archive order) as typed grid cells, with the formatting-unreadable
 * flag. Percent and date cells carry the display the user sees; the
 * canonical text is the stored number, exact. The styles part is capped at
 * MAX_STYLES_BYTES compressed before it is read at all.
 */
export const readXlsxGridDetailed = (
  data: Buffer,
  sheetName?: string,
  maxBytes: number = MAX_WORKBOOK_BYTES,
): XlsxGridRead => {
  try {
    const entries = zipEntries(data)
    const budget: Budget = { remaining: maxBytes }
    const part = (name: string): string => {
      const entry = entries.get(name)
      if (!entry) throw malformed()
      return entryData(data, entry, budget).toString('utf8')
    }
    const shared = entries.has('xl/sharedStrings.xml')
      ? sharedStrings(part('xl/sharedStrings.xml'))
      : []
    const stylesEntry = entries.get('xl/styles.xml')
    const formats: CellFormats =
      stylesEntry === undefined
        ? PLAIN_FORMATS
        : stylesEntry.compressedSize > MAX_STYLES_BYTES
          ? { specs: [], unreadable: true }
          : cellFormats(part('xl/styles.xml'))
    const declared = declaredSheets(entries, part)
    let sheetPart: string
    if (sheetName !== undefined) {
      const found = declared?.find((sheet) => sheet.name === sheetName)
      if (!found) throw new MissingSheetError()
      sheetPart = found.part
    } else if (declared?.[0]) sheetPart = declared[0].part
    else sheetPart = firstSheetPart(entries, part)
    return {
      rows: sheetGrid(part(sheetPart), shared, formats),
      formattingUnreadable: formats.unreadable,
    }
  } catch (error) {
    if (error instanceof WorkbookParseError) throw error
    throw malformed()
  }
}

/** Reads one worksheet as typed grid cells (see readXlsxGridDetailed for the flag). */
export const readXlsxGrid = (
  data: Buffer,
  sheetName?: string,
  maxBytes: number = MAX_WORKBOOK_BYTES,
): GridCell[][] => readXlsxGridDetailed(data, sheetName, maxBytes).rows

/**
 * Maps the first worksheet onto the workbook contract. Extra columns are
 * ignored and the four required columns may be in any order. Record numbers
 * count parsed rows (blank rows are dropped), not worksheet row numbers.
 */
export const parseWorkbookXlsx = (
  data: Buffer,
  maxBytes: number = MAX_WORKBOOK_BYTES,
): WorkbookRow[] => {
  const rows = readXlsxRows(data, maxBytes)
  const header = rows[0]
  if (!header) throw new WorkbookParseError('bad_header')
  const columns = headerColumns(header, 1)
  const ids = new Set<string>()
  return rows.slice(1).map((row, index) => {
    const record = REQUIRED.map((name) => row[columns[name] ?? -1] ?? '')
    return parseWorkbookRow(record, ids, index + 2, 'malformed_xlsx')
  })
}
